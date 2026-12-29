/**
 * @fileOverview AI 用量看板端点（A-08）：个人用量摘要（仅本人）+ 平台用量聚合（管理面，由业务服务内网转调）
 * @module routes/core/usage
 * @description
 * 只读 llmUsage 账本（不含会话/消息内容）。鉴权=内网互信 `user-info`（缺失 401）：
 *  - `/my/summary` 只按调用者自身 userCode 聚合（不接受外部传 userCode，防枚举他人）；
 *  - `/admin/summary` 的平台权限闸在业务侧（design.api ipmi 路由，页面权限 cw2pc-design-ipmi-browse），
 *    本端点不出现在对公众网关上，仅供集群内业务服务转调。
 */
import {getDefaultResponseSchema} from '../../../plugins/format-reply.js'
import {getMyUsage, getPlatformUsage, USAGE_WINDOW_DAYS, PLATFORM_TOP_USERS} from '../../../services/core/usageBoard.js'

export const autoPrefix = '/core/usage'

const SUM_PROPS = {
    runs: {type: 'number'},
    modelCalls: {type: 'number'},
    promptTokens: {type: 'number'},
    completionTokens: {type: 'number'},
    totalTokens: {type: 'number'},
    cachedTokens: {type: 'number'},
    billablePromptTokens: {type: 'number'},
    reasoningTokens: {type: 'number'},
    credits: {type: 'number'},
    creditsPriced: {description: 'true=按权重计价；false=窗口内含未计价行（按 token 计数）；null=窗口内无计价事实'},
}
const GROUP_PROPS = (key) => ({type: 'object', properties: {[key]: {type: 'string'}, ...SUM_PROPS}})
const BOARD_PROPS = {
    days: {type: 'number'},
    since: {type: 'string'},
    today: {type: 'string'},
    totals: {type: 'object', properties: SUM_PROPS},
    daily: {type: 'array', items: {type: 'object', properties: {day: {type: 'string'}, ...SUM_PROPS}}},
    byChannel: {type: 'array', items: GROUP_PROPS('channel')},
    byModel: {type: 'array', items: GROUP_PROPS('llmModel')},
}

function requireUser(request) {
    if (!request.userInfo?.userCode) {
        const err = new Error('缺少有效的用户身份（user-info）')
        err.statusCode = 401
        throw err
    }
    return request.userInfo.userCode
}

export default async function (fastify, opts) {
    fastify.post('/my/summary', {
        schema: {
            tags: ['usage'],
            description: '个人 AI 用量看板（仅调用者本人）：近 N 天（缺省 7，1~31）按天/频道/模型汇总 token 与规范化消耗；只读账本不含内容',
            summary: '个人 AI 用量摘要',
            body: {
                type: 'object',
                properties: {days: {type: 'number', minimum: 1, maximum: USAGE_WINDOW_DAYS.max}},
            },
            response: {default: getDefaultResponseSchema(BOARD_PROPS)},
        },
    }, async function (request, reply) {
        const userCode = requireUser(request)
        return await getMyUsage(userCode, {days: request.body?.days})
    })

    fastify.post('/admin/summary', {
        schema: {
            tags: ['usage'],
            description: '平台 AI 用量看板（管理面，集群内业务服务转调）：近 N 天按天/频道/模型/用户汇总；可选 channel/userCode 过滤；用户榜 topN（缺省 20，最大 50）+ userCount 全量计数',
            summary: '平台 AI 用量聚合',
            body: {
                type: 'object',
                properties: {
                    days: {type: 'number', minimum: 1, maximum: USAGE_WINDOW_DAYS.max},
                    channel: {type: 'string', maxLength: 64},
                    userCode: {type: 'string', maxLength: 80},
                    topUsers: {type: 'number', minimum: 1, maximum: PLATFORM_TOP_USERS.max},
                },
            },
            response: {
                default: getDefaultResponseSchema({
                    ...BOARD_PROPS,
                    byUser: {type: 'array', items: {type: 'object', properties: {userCode: {type: 'string'}, lastDay: {type: 'string'}, ...SUM_PROPS}}},
                    userCount: {type: 'number'},
                    userLimit: {type: 'number'},
                }),
            },
        },
    }, async function (request, reply) {
        requireUser(request)
        const {days, channel, userCode, topUsers} = request.body || {}
        return await getPlatformUsage({days, channel, userCode, topUsers})
    })
}
