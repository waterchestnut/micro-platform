/**
 * @fileOverview kafka的相关客户端操作
 * @author xianyang
 * @module
 */

import {Producer, stringSerializers, Consumer, stringDeserializers, Admin} from '@platformatic/kafka'
import {createDrainController, resolveDrainBudget} from '../core/policy/drainPolicy.js'

const kafkaConfig = statistic.config.kafka
const logger = statistic.logger

const defaultClient = {
    clientId: kafkaConfig.clientId,
    bootstrapBrokers: kafkaConfig.brokers,
    ...kafkaConfig.retry,
    sasl: kafkaConfig.sasl,
    autocreateTopics: kafkaConfig.autocreateTopics
}

export default defaultClient

const producerList = []

function getProducer(usedClient) {
    let producer = producerList.find(_ => _.usedClient === usedClient)?.producer
    if (!producer) {
        producer = new Producer({
            ...usedClient,
            serializers: stringSerializers,
        })
        producerList.push({usedClient, producer})
    }
    return producer
}

/**
 * 生成kafka客户端配置
 * @author xianyang
 * @param {String} clientPrefix 客户端ID前缀
 * @param {Array} [brokers] kafka服务端连接列表
 * @param {Object} [sasl] 简单认证
 * @returns {Object} 客户端配置
 */
export const createClient = (clientPrefix, brokers = kafkaConfig.brokers, sasl = kafkaConfig.sasl) => {
    let prefix = process.env.CLIENT_PREFIX || clientPrefix
    let clientId = prefix + '-' + kafkaConfig.clientId + (process.env.CLIENT_ID ? ('-' + process.env.CLIENT_ID) : '')
    return {
        clientId,
        bootstrapBrokers: brokers,
        ...kafkaConfig.retry,
        sasl,
        autocreateTopics: kafkaConfig.autocreateTopics
    }
}

/**
 * 生产者角色发送数据
 * @author xianyang
 * @param {Array<Object>|String} msgsArg 标准形: 消息列表(每项含 topic; 其余字段 key/value/partition/headers/timestamp); 传 String 时为老式兼容形态的 topic
 * @param {Object|String} [groupIdOrClient] 标准形: 客户端配置(缺省用本文件 defaultClient); 老式兼容形态下为 groupId(kafkajs 遗留参数, 忽略即弃)
 * @param {Array<Object>} [msgsLegacy] 仅老式兼容形态生效: 消息列表
 * @param {Object} [clientArg] 仅老式兼容形态生效: 客户端配置
 * @returns {Boolean} 发送是否成功
 * @note 标准形 sendMessage(msgs[, client]); 老式 sendMessage(topic, groupId, msgs, client) 仅作外部/遗漏处兜底, 全生态调用点已标准化, 新代码一律标准形
 */
export const sendMessage = async (msgsArg, groupIdOrClient, msgsLegacy, clientArg) => {
    /**
     * 统一签名: sendMessage(msgs, client)。兼容迁移前的老调用 sendMessage(topic, groupId, msgs, client)
     * (groupId 为 kafkajs 时代遗留参数, 生产者不需要; 各仓 statistic/cron 等调用面广, 兼容层消除改造风险)。
     */
    let msgs, client
    if (typeof msgsArg === 'string') {
        client = clientArg || defaultClient
        msgs = (msgsLegacy || []).map(m => ({topic: msgsArg, ...m}))
    } else {
        client = (groupIdOrClient && !Array.isArray(groupIdOrClient)) ? groupIdOrClient : defaultClient
        msgs = msgsArg
    }
    try {
        const producer = getProducer(client)
        await producer.send({
            messages: msgs,
            acks: 1
        })
        return true
    } catch (error) {
        if (error.code === 'PLT_KFK_CONNECTION_ERROR') {
            let idx = producerList.findIndex(_ => _.usedClient === client)
            if (idx > -1) {
                const [stale] = producerList.splice(idx, 1)
                // 必须先close再剔除：只删引用会让旧Producer的socket/SASL/重试缓冲永久驻留（proposals/kafka-client-stream-leak）
                try {
                    await stale.producer.close()
                } catch (e) {
                    logger.error('关闭失效producer出错：' + e)
                }
            }
        }
        throw error
    }
}

/**
 * 消费者订阅消息
 * @author xianyang
 * @param {Array} topics 订阅的消息主题列表
 * @param {String} groupId 分组
 * @param {Function} callback 回调函数，传参：{topic, partition, msg}
 * @param {Object} [client] 客户端实例
 * @param {Object} [options] 其他consume参数
 * @returns {Promise<Object>} 消费者实例
 * 流重建互斥约定（proposals/kafka-client-stream-leak）：
 * 任一时刻只允许一条建流在途；旧流必须先destroy并等到close再建新流，
 * 否则error定时器与rebalance-join并发建流时只会有一条被activeStream记住，
 * 另一条成为永远无人销毁的"孤儿流"（持有fetch缓冲并重复消费，数天内可达GB级）。
 */
export const subscribe = async (topics, groupId, callback, client = defaultClient, options = {}) => {
    let consumer = makeConsumer()
    const lifecycle = { close: () => consumer.close() }   // 晚绑定：信号/异常处理始终 close 到"当前" consumer
    function makeConsumer() {
        return new Consumer({ ...client, groupId, deserializers: stringDeserializers })
    }
    let rebuilding = false
    let streamRecreatesForCommit = 0
    let rebuildCount = 0
    const COMMIT_ESCALATE = parseInt(process.env.KAFKA_COMMIT_RECREATE_ESCALATE || '3', 10)
    const MAX_REBUILD = parseInt(process.env.KAFKA_MAX_CONSUMER_REBUILD || '2', 10)

    /**
     * 停机排空控制器：`Consumer#close()` 实测只 leave group + 关连接，**不等在途 callback**，
     * 而 close 之后 `message.commit()` 会失败 —— 所以必须"先停止拉新 → 等在途提交 → 再 close"。
     * 顺序颠倒的写法（先 close 再等）看着也在"等"，实际是把干完活的位点丢掉，等于白干一遍。
     */
    const drain = createDrainController()

    let activeStream = null
    let recreateTimer = null
    let creating = null
    let stopping = false
    let commitFailures = 0
    let membershipCheckTimer = null
    let memberLostStreak = 0

    registerErrorHandler(lifecycle, {
        /**
         * @description 收到信号后的排空动作（在 close 之前跑）
         * @param {String} signal 信号名
         * @returns {Promise<Object>} 排空结果，供处理器写日志
         */
        onSignal: async (signal) => {
            const budget = resolveDrainBudget({
                envValue: process.env.KAFKA_DRAIN_TIMEOUT_MS,
                terminationGraceSeconds: process.env.TERM_GRACE_PERIOD_SECONDS,
                preStopSeconds: process.env.PRE_STOP_SECONDS,
            })
            const snap = drain.beginDraining()
            if (activeStream && !activeStream.destroyed) {
                activeStream.pause()
            }
            const r = await drain.waitForDrain(budget.budgetMs)
            /**
             * 排空之后、close 之前必须把流**销毁**，只 pause 不够。
             * 实测证据（dev 现场，`consumer-drain-probe`）：pause 完直接 close 会报
             *   `PLT_KFK_USER: Cannot leave group while consuming messages.`
             * 也就是"干净退组"根本没发生 —— 别的成员只能等连接断开或 sessionTimeout。
             * destroy 放在 waitForDrain 之后是刻意的：早一步就会掐断正在提交的位点。
             * 2s 兜底是必须的：close 事件不来也不能把退出预算吃光。
             */
            const dying = activeStream
            if (dying && !dying.destroyed) {
                await new Promise(resolve => {
                    dying.once('close', resolve)
                    dying.destroy()
                    setTimeout(resolve, 2000)
                })
            }
            logger.warn(`Kafka 停机排空: signal=${signal} 预算=${budget.budgetMs}ms(${budget.reason}, env采纳=${budget.applied}) `
                + `置位时在途=${snap.wasInFlight} 结果=${r.drained ? '已排空' : '超时未排空'} 等待=${r.waitedMs}ms `
                + `流已销毁=${dying ? String(!!dying.destroyed) : '无流'} `
                + `未提交=${JSON.stringify(r.pending)}${r.pending.length ? ' ⇒ 这些消息会被其他成员重跑（at-least-once）' : ''}`)
            return r
        },
    })

    attachConsumerHandlers()
    const withTimeout = (promise, ms) => {
        let timer = null
        return Promise.race([
            promise,
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error('Kafka commit timeout')), ms)
            })
        ]).finally(() => clearTimeout(timer))
    }

    /**
     * 流重建的无限重试调度 —— 必须重试到成功或停机为止, 一次性重试不行。
     * 实测教训(cw2pc dev 2026-11-16): broker leader 选举抖动导致流全灭, 3s 后的重建又失败一次,
     * 旧逻辑只打日志就放弃; 消费者变"Running 僵尸"(pm2 online、无流、group EMPTY), 16 小时未再入组。
     * 指数退避 3s→60s, 建流成功后复位; 重试期间每次失败一条日志。
     */
    let recreateDelay = 3000
    function scheduleRecreate() {
        if (stopping || drain.draining || recreateTimer) return
        recreateTimer = setTimeout(() => {
            recreateTimer = null
            createStream()
                .then(s => { if (s) recreateDelay = 3000 })
                .catch(err => {
                    logger.error(`Failed to recreate stream (下一次约 ${recreateDelay}ms 后重试):` + err)
                    recreateDelay = Math.min(recreateDelay * 2, 60000)
                    scheduleRecreate()
                })
        }, recreateDelay)
    }

    async function createStream() {
        /**
         * `drain.draining` 也必须挡在这里。理由不是防御性冗余：
         * 我把 close 排到排空之后（否则 commit 会失败），而 `stopping` 是由 `client:close` 置位的 ——
         * 于是"排空期间"这一段里 stopping 还是 false，此时流一旦 error/end，
         * 下面的定时器就会**再建一条新流继续 fetch**。
         * 分发消息时 drain.start() 固然会拒绝，但"停机过程中还在向 broker 要活"这件事本身就该停。
         */
        if (stopping || drain.draining) return null
        if (creating) return creating // 已有建流在途，复用同一Promise（互斥，防孤儿流）
        creating = (async () => {
            try {
                const old = activeStream
                if (old && !old.destroyed) {
                    activeStream = null
                    // 销毁旧流并等到close，避免新旧两条流并存重复消费/重复commit
                    await new Promise(resolve => {
                        old.once('close', resolve)
                        old.destroy()
                        setTimeout(resolve, 3000) // 兜底：close不来也不能卡死重建
                    })
                }
                if (stopping || drain.draining) return null

                let stream = await consumer.consume({
                    autocommit: false,
                    topics,
                    sessionTimeout: 30000,
                    heartbeatInterval: 3000,
                    maxBytes: 256 * 1024,
                    ...options
                })

                stream.on('data', async (message) => {
                    const ref = `${message.topic}/${message.partition}/${message.offset}`
                    if (!drain.start(ref)) {
                        /**
                         * 已经在停机排空：这条**不处理也不提交**。
                         * 不提交是刻意的 —— 位点留在原地，leave group 之后别的成员会取走；
                         * 要是这里顺手 commit 了，就等于把没干过的活标记成干过（真丢消息）。
                         */
                        logger.warn(`Kafka 停机中，不接新消息（offset 不提交，留给其他成员）: ${ref}`)
                        stream.pause()
                        return
                    }
                    try {
                        logger.info(`Message received [Topic: ${message.topic}, Partition: ${message.partition}, Offset: ${message.offset}]`)
                        stream.pause()

                        await callback({topic: message.topic, partition: message.partition, msg: message.value})
                    } catch (error) {
                        logger.error('Error processing message:' + error)
                    } finally {
                        try {
                            if (typeof message.commit === 'function') {
                                await withTimeout(message.commit(), 5000)
                                commitFailures = 0
                                streamRecreatesForCommit = 0
                                rebuildCount = 0
                            }
                        } catch (e) {
                            logger.error('Kafka commit failed:' + e)
                            // 连续commit失败≈membership已丢失（broker端组显示EMPTY但fetch不受校验、进程还在消费）；
                            // 心跳rejoin失败后库不会再自愈，这里强制重建流触发重新入组（proposals/kafka-client-stream-leak）
                            if (++commitFailures >= 3) {
                                commitFailures = 0
                                if (++streamRecreatesForCommit >= COMMIT_ESCALATE) {
                                    logger.warn('Kafka commit 连续超时且重建流仍未恢复（疑 coordinator/连接 wedge）→ 升级重建 Consumer')
                                    rebuildConsumer()
                                } else {
                                    logger.warn('Kafka commit连续失败，疑似丢失组成员身份，强制重建流以重新入组')
                                    scheduleRecreate()
                                }
                            }
                        }
                        /**
                         * finish 放在 commit **之后**：排空完成的定义是"活干完且位点提交已尝试"，
                         * 不是"callback 返回了"。否则 close 会插在 commit 前面，等于白干。
                         */
                        drain.finish(ref)
                        if (!drain.draining && !stream.destroyed) stream.resume()
                    }
                })

                stream.on('error', (err) => {
                    if (stopping || drain.draining || activeStream !== stream) return // 已被替换的旧流，错误直接丢弃
                    if (recreateTimer) return
                    logger.error('Kafka Stream runtime error:' + err)
                    recreateTimer && clearTimeout(recreateTimer)
                    recreateTimer = null
                    scheduleRecreate()
                })

                stream.on('end', () => {
                    if (stopping || drain.draining || activeStream !== stream) return
                    if (recreateTimer) return
                    logger.warn('Stream ended')
                    recreateTimer && clearTimeout(recreateTimer)
                    recreateTimer = null
                    scheduleRecreate()
                })

                activeStream = stream
                recreateDelay = 3000
                logger.info('Consumer stream created successfully')
                return stream
            } finally {
                creating = null
            }
        })()
        return creating
    }

    createStream().catch(err => {
        logger.error('Initial consumer stream failed, will keep retrying:' + err)
        scheduleRecreate()
    })

    /**
     * 失组看门狗·周期对账（kafka-membership-watchdog）：库 rejoin 放弃后可能既不 error 也不 end，
     * 低峰无消息时 commit 看门狗也不响，组却已 EMPTY（memberId 归 null——库自身即以 memberId===null 作 joinNeeded 判据）。
     * 每 60s 独立核对：流健在但 memberId 连续两拍为空=僵尸，强制重建入组。连续两拍(≥120s)远超正常 rebalance 秒级空窗，不误触。
     */
    membershipCheckTimer = setInterval(() => {
        if (stopping || drain.draining) return
        if (!activeStream || activeStream.destroyed) return // 无流由 error/end/join 路径负责，这里只管"有流却失组"
        // 存活双信号：① memberId 为空（库以 leave/UNKNOWN_MEMBER 归 null）；② 连接被静默冻结时库既不抛事件、memberId 也可能滞留旧值，
        // 但 lastHeartbeat 仅在心跳收到 ACK 时刷新（库 #lastHeartbeat=new Date 在成功分支），故 ACK 过旧即为掉组/僵尸。
        const hb = consumer.lastHeartbeat
        const hbStaleMs = hb ? Date.now() - hb.getTime() : Infinity
        const hbStaleThreshold = parseInt(process.env.KAFKA_MEMBERSHIP_HEARTBEAT_STALE_MS || '90000', 10)
        if (consumer.memberId && hbStaleMs <= hbStaleThreshold) {
            memberLostStreak = 0
            return
        }
        if (++memberLostStreak >= 2) {
            memberLostStreak = 0
            logger.warn('失组看门狗：流健在但 ' + (!consumer.memberId ? 'memberId 为空' : '心跳已 ' + Math.round(hbStaleMs / 1000) + 's 未确认') + '（判定掉组/僵尸），强制重建入组')
            scheduleRecreate()
        }
    }, parseInt(process.env.KAFKA_MEMBERSHIP_CHECK_MS || '60000', 10))
    membershipCheckTimer.unref?.()


    function attachConsumerHandlers() {
        consumer.on('error', err => {
            logger.error('Kafka consumer error:' + err)
            if (!stopping && !rebuilding && !drain.draining) scheduleRecreate()
        })
        consumer.on('consumer:heartbeat:error', () => {
            logger.warn('Kafka consumer heartbeat error（疑似掉组），触发重建入组')
            if (!stopping && !rebuilding && !drain.draining) scheduleRecreate()
        })
        consumer.once('client:close', () => {
            if (rebuilding) return // 主动重建旧 consumer 触发的 close：不是真停机，不置 stopping、不清 timer
            stopping = true
            if (recreateTimer) { clearTimeout(recreateTimer); recreateTimer = null }
            if (membershipCheckTimer) { clearInterval(membershipCheckTimer); membershipCheckTimer = null }
        })
        consumer.on('consumer:group:rebalance', () => { logger.warn('Kafka rebalance in progress') })
        consumer.on('consumer:group:join', () => {
            if (stopping || (activeStream && !activeStream.destroyed)) return
            logger.info('Kafka rebalance completed, no active stream, creating new stream')
            createStream().catch(err => logger.error('Failed to create stream after rebalance:' + err))
        })
    }
    function rebuildConsumer() {
        if (stopping || drain.draining) return
        rebuildCount++
        if (rebuildCount > MAX_REBUILD) {
            logger.error('失组看门狗：Consumer 重建 ' + rebuildCount + ' 次仍无法恢复 commit（coordinator/连接持续 wedge），退出进程交编排重启换新连接')
            process.exit(1)
        }
        logger.warn('失组看门狗升级：重建 Consumer 以换新连接（第 ' + rebuildCount + ' 次，上限 ' + MAX_REBUILD + '）')
        rebuilding = true
        if (activeStream && !activeStream.destroyed) { try { activeStream.destroy() } catch (e) {} }
        activeStream = null
        const old = consumer
        try { const c = old.close(true); if (c && typeof c.catch === 'function') c.catch(() => {}) } catch (e) {}
        consumer = makeConsumer()
        attachConsumerHandlers()
        commitFailures = 0; streamRecreatesForCommit = 0; memberLostStreak = 0; creating = null; recreateDelay = 3000
        rebuilding = false
        scheduleRecreate()
    }
    return lifecycle
}

/**
 * 进程出错时消费者错误处理
 * @param {Object} consumer 消费者对象
 * @param {Object} [hooks] 停机钩子
 * @param {Function} [hooks.onSignal] 收到 SIGTERM/SIGINT 时**先于 close** 执行的排空动作
 * @param {Function} [hooks.exit] 退出动作（默认 process.exit；仅测试注入，用于断言真实顺序）
 */
function registerErrorHandler(consumer, hooks = {}) {
    for (let type of ['unhandledRejection', 'uncaughtException']) {
        process.once(type, async e => {
            try {
                logger.error(`process.on ${type}`)
                logger.error(e)
                await consumer.close()
            } finally {
                process.exit(1)
            }
        })
    }

    for (let type of ['SIGTERM', 'SIGINT']) {
        process.once(type, async () => {
            logger.warn(`Received ${type}, closing consumer gracefully`)
            try {
                /**
                 * 顺序要紧：先排空在途（含 commit），再 close。
                 * close 会 leave group + 关连接，之后再提交必然失败 ——
                 * 那种"看起来等了、其实等到的是一个已经关掉的客户端"的写法是本模块要避免的原型。
                 */
                if (typeof hooks.onSignal === 'function') {
                    try {
                        await hooks.onSignal(type)
                    } catch (e) {
                        /**
                         * 排空自己出错**不能**连带跳过 close：跳过就等于不 leave group，
                         * 组里其他成员要等满 sessionTimeout(30s) 才接管，
                         * 一个已经失败的等待反而把停机拖得更久。
                         */
                        logger.error(`Kafka 停机排空异常（继续 close 以触发重新分配）: ${e.stack || e}`)
                    }
                }
                await consumer.close()
            } catch (err) {
                logger.error(`Error closing consumer on ${type}: ${err}`)
            } finally {
                /**
                 * 退出动作可以从外面换掉：只有一个会 `process.exit` 的函数没法被测。
                 * 生产默认就是 process.exit，测试注入一个记账函数，才能断言"排空 → close → 退出"的真实顺序。
                 */
                ;(hooks.exit || ((code) => process.exit(code)))(0)
            }
        })
    }
}

/**
 * 导出只为一条测试：`先排空 → 再 close → 才退出` 是这次改动的核心不变量，
 * 不导出就只能靠读代码相信它，而读代码这件事我今天已经错过几次了。
 */
export {registerErrorHandler}
export async function listAllGroups() {
    const admin = new Admin({
        ...defaultClient
    })
    console.log(await admin.listGroups())
}
