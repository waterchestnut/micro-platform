/**
 * @fileOverview CARSI 教育联邦认证 OAuth2 登录（本系统作为 SP，走 CARSI SP OAuth 网关）
 * 接口口径以 CARSI 官方文档为准（wiki《3. 通过CARSI SP OAuth网关接入》《CARSI SP+OAuth认证接口》），要点：
 * 1. /api/authorize 只需 response_type=code、client_id、state（可选 resource_id），没有 scope 参数；
 *    能拿到哪些属性由会员自服务里"SP需要的属性"勾选决定，不是 scope 决定。
 * 2. /api/token 用 grant_type/client_id/client_secret/code（POST x-www-form-urlencoded），不需要 redirect_uri；
 *    授权码有效期10分钟，换取令牌后立即失效；access_token 有效期60分钟。
 * 3. /api/resource 用 access_token + client_id 作参数（不是 Bearer 头），
 *    返回的 carsi-persistent-uid / carsi-affiliation / resource_id 是用SP公钥加密的BASE64密文，需私钥解密。
 * 4. 端点域名由 client_id 决定：预上线 spoauth2pre.carsi.edu.cn，线上 sp-{client_id}.carsi.edu.cn。
 * @author menglb
 * @module services/carsi/carsiLogin
 */

import userInfoDac from '../../daos/core/dac/userInfoDac.js'
import carsiUserDac from '../../daos/core/dac/carsiUserDac.js'
import redisClient from '../../daos/cache/redisClient.js'
import retSchema from '../../daos/retSchema.js'
import {generateToken} from '../core/userUtils.js'
import {decryptCarsiField, getCarsiPrivateKey} from './carsiRsa.js'

const tools = ucenter.tools
const logger = ucenter.logger
const config = ucenter.config
const carsiStatePrefix = 'carsiLogin:state:'
const carsiPendingPrefix = 'carsiLogin:pending:'

/** CARSI 的 carsi-affiliation 身份取值 → 平台角色，未列出的身份（alum/member/affiliate/other）不自动分配组 */
const carsiRoleMap = {
    student: 'student',
    faculty: 'teacher',
    staff: 'teacher',
    employee: 'teacher',
}

/**
 * @description 检查CARSI配置齐备性，缺什么就返回对应env名，便于运维一眼定位
 * @returns {String} 缺失项名称，齐备返回空串
 */
export function getCarsiConfigMiss() {
    const carsi = config.carsi || {}
    if (!carsi.clientId) return 'carsi_client_id'
    if (!carsi.clientSecret) return 'carsi_client_secret'
    if (!carsi.authorizeUrl) return 'carsi_authorize_url'
    if (!carsi.tokenUrl) return 'carsi_token_url'
    if (!carsi.resourceUrl) return 'carsi_resource_url'
    if (!carsi.redirectUri) return 'carsi_redirect_uri'
    if (!getCarsiPrivateKey()) return 'carsi_private_key'
    return ''
}

/**
 * @description 生成CARSI OAuth登录URL
 * @param {String} [resourceId] 可选，登录后要回到的地址或业务自定义串（CARSI 会原样带回，需urlencode）
 * @returns {Promise<String|null>} 跳转地址，配置不齐返回 null
 */
export async function getCarsiLoginUrl(resourceId) {
    const miss = getCarsiConfigMiss()
    if (miss) {
        logger.error(`CARSI登录未配置，缺少 ${miss}`)
        return null
    }
    const carsiConfig = config.carsi
    const state = tools.getUUID()
    await redisClient.setValue(carsiStatePrefix + state,
        {status: 'pending', resourceId: resourceId || ''}, carsiConfig.stateExpiresTime)

    let url = carsiConfig.authorizeUrl
        + '?response_type=code'
        + '&client_id=' + encodeURIComponent(carsiConfig.clientId)
        + '&state=' + encodeURIComponent(state)
    if (resourceId) {
        url += '&resource_id=' + encodeURIComponent(resourceId)
    }
    return url
}

/**
 * @description 处理CARSI OAuth回调：换令牌 → 取属性 → 解密 → 关联/注册平台账号
 * @param {String} code 授权码
 * @param {String} state 状态标识
 * @returns {Promise<Object>} {code, msg, data}
 */
export async function handleCarsiCallback(code, state, currentUserCode = '') {
    if (!code || !state) return retSchema.FAIL_CARSI_PARAM_MISS

    const miss = getCarsiConfigMiss()
    if (miss) {
        logger.error(`CARSI回调时配置缺失：${miss}`)
        return retSchema.FAIL_CARSI_CONFIG_MISS
    }

    const stateKey = carsiStatePrefix + state
    const stateInfo = await redisClient.getValue(stateKey)
    if (!stateInfo) return {code: 8003, msg: '登录已过期'}

    try {
        const carsiConfig = config.carsi
        const tokenResult = await exchangeCodeForToken(code, carsiConfig)
        if (!tokenResult || tokenResult.error || !tokenResult.access_token) {
            logger.error('CARSI token交换失败: ' + JSON.stringify(tokenResult))
            return retSchema.FAIL_CARSI_TOKEN_FAILED
        }

        const attrs = await getResource(tokenResult.access_token, carsiConfig)
        if (!attrs) return retSchema.FAIL_CARSI_RESOURCE_FAILED


        return await carsiLoginOrRegister(attrs, stateInfo, currentUserCode)
    } catch (err) {
        logger.error('CARSI回调错误:', err)
        return retSchema.FAIL_CARSI_SERVER_ERROR
    } finally {
        /*授权码一次性，无论成败都作废state，避免同一state被重放*/
        await redisClient.delValue(stateKey)
    }
}

/**
 * @description 第二步：用授权码换访问令牌
 * @param {String} code 授权码
 * @param {Object} cfg carsi配置
 * @returns {Promise<Object>} 令牌响应，异常时返回 {error, detail}
 */
async function exchangeCodeForToken(code, cfg) {
    const body = new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        code,
    })
    return postForm(cfg.tokenUrl, body, cfg)
}

/**
 * @description 表单POST，统一处理非200与非JSON，避免把网关HTML错误页当令牌解析
 */
async function postForm(url, body, cfg) {
    let res
    try {
        res = await fetch(url, {
            method: 'POST',
            headers: {'Content-Type': 'application/x-www-form-urlencoded'},
            body: body.toString(),
            signal: AbortSignal.timeout(cfg.httpTimeoutMs || 10000),
        })
    } catch (err) {
        return {error: 'request_failed', detail: err.message}
    }
    const text = await res.text()
    if (!res.ok) {
        return {error: `http_${res.status}`, detail: text.slice(0, 500)}
    }
    try {
        return JSON.parse(text)
    } catch (err) {
        return {error: 'bad_json', detail: text.slice(0, 500)}
    }
}

/**
 * @description 第三步：调用 /api/resource 并解密属性
 * @param {String} accessToken 访问令牌
 * @param {Object} cfg carsi配置
 * @returns {Promise<Object|null>} {uid, affiliation, idpDomain, resourceId, released}，失败返回 null
 */
async function getResource(accessToken, cfg) {
    const query = new URLSearchParams({access_token: accessToken, client_id: cfg.clientId})
    const requestUrl = `${cfg.resourceUrl}?${query.toString()}`
    /** 完整请求 URL 落日志: 联调期可直接发给 CARSI 复现(注意 access_token 60 分钟过期, 日志含凭据勿外传) */
    logger.info('CARSI resource请求URL: ' + requestUrl)
    let res
    try {
        res = await fetch(requestUrl, {
            signal: AbortSignal.timeout(cfg.httpTimeoutMs || 10000),
        })
    } catch (err) {
        logger.error('CARSI resource接口请求失败: ' + err.message)
        return null
    }
    const text = await res.text()
    if (!res.ok) {
        logger.error(`CARSI resource接口异常 http_${res.status}: ${text.slice(0, 500)}`)
        return null
    }
    /** 原始响应全文(值为 RSA 密文, 非明文, 可安全落日志; 截 2000 防超长) */
    logger.info('CARSI resource响应text: ' + text.slice(0, 2000))
    let raw
    try {
        raw = JSON.parse(text)
    } catch (err) {
        logger.error('CARSI resource返回非JSON: ' + text.slice(0, 500))
        return null
    }
    /**
     * 属性摘要日志(联调排查用): 每键输出结构标记——空值/类型/密文长度与前缀。
     * 值本身是 RSA 密文(仅本系统私钥可解), 打前缀不构成敏感泄露;
     * 空值显式标 <EMPTY>, 用于区分"未勾选属性(键缺失)"与"勾选了但 IdP 未释放值"(键在值空)。
     */
    logger.info('CARSI resource属性摘要: ' + JSON.stringify(Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, describeCarsiAttr(v)]))))

    const uid = decryptCarsiField(raw['carsi-persistent-uid'])
    const affiliation = decryptCarsiField(raw['carsi-affiliation'])
    const resourceId = decryptCarsiField(raw.resource_id)
    if (uid === null || affiliation === null || resourceId === null) {
        logger.error('CARSI属性解密失败，请核对提交给CARSI的公钥与服务器私钥是否配对')
        return null
    }
    if (!uid) {
        logger.error('CARSI返回的carsi-persistent-uid为空值(键在响应中但IdP未实际释放, 需查IdP端eduPersonTargetedID发布策略): ' + Object.keys(raw).join(','))
        return null
    }
    const {role, idpDomain} = parseCarsiAffiliation(affiliation)
    logger.info(`CARSI属性解密成功: uid=${String(uid).slice(0, 12)}…(len ${String(uid).length}), affiliation=${affiliation}, role=${role}, idpDomain=${idpDomain}, resource_id=${String(resourceId).slice(0, 40)}`)
    return {uid, affiliation, role, idpDomain, resourceId, released: Object.keys(raw)}
}

/**
 * @description resource 响应单值结构摘要(排查日志用)
 * @param {*} v 属性原始值
 * @returns {String} 摘要标记
 */
function describeCarsiAttr(v) {
    if (v === null || v === undefined || v === '') return '<EMPTY>'
    if (typeof v !== 'string') return `<${typeof v}>` + JSON.stringify(v).slice(0, 60)
    return `len${v.length}|${v.slice(0, 24)}`
}

/**
 * @description 解析 carsi-affiliation（形如 student@zju.edu.cn）为平台角色与机构域名
 * @param {String} affiliation 身份归属
 * @returns {{role: String, idpDomain: String}}
 */
export function parseCarsiAffiliation(affiliation) {
    if (!affiliation) return {role: '', idpDomain: ''}
    const [identity = '', domain = ''] = String(affiliation).trim().toLowerCase().split('@')
    return {role: carsiRoleMap[identity] || '', idpDomain: domain}
}

/**
 * @description 按CARSI身份关联或注册平台账号
 * @param {Object} attrs 解密后的CARSI属性
 * @param {Object} stateInfo state缓存内容（含resourceId）
 * @returns {Promise<Object>}
 */
async function carsiLoginOrRegister(attrs, stateInfo, currentUserCode = '') {
    const {uid, affiliation, role, idpDomain} = attrs
    const resourceId = attrs.resourceId || stateInfo?.resourceId || ''

    const mapping = await carsiUserDac.getByUid(uid)

    /*换绑意图：已映射其他账号且当前会话是已登录的另一账号 → 走绑定页确认(单校直连模式)*/
    if (mapping?.userCode && currentUserCode && mapping.userCode !== currentUserCode) {
        const pendingToken = tools.getUUID()
        await redisClient.setValue(carsiPendingPrefix + pendingToken,
            {uid, affiliation, idpDomain, role, resourceId}, config.carsi.pendingExpiresTime || 600)
        logger.info(`carsi 换绑意图: uid 已绑 ${mapping.userCode}, 当前会话 ${currentUserCode} → pending-bind`)
        return {code: 0, data: {status: 'pending-bind', pendingToken, boundToOther: true,
            carsiRole: role, carsiIdpDomain: idpDomain, carsiResourceId: resourceId}}
    }

    if (mapping?.userCode) {
        const user = await userInfoDac.getByCode(mapping.userCode)
        if (!user) return retSchema.FAIL_USER_NOT_EXIST
        if (user.status !== 0) return retSchema.FAIL_USER_DISABLE

        await carsiUserDac.update({uid, affiliation, idpDomain, role, updateTime: new Date()}, {uid})
        const userDetail = await generateToken(user, true)
        return {
            code: 0, msg: '登录成功',
            data: {...userDetail, carsiRole: role, carsiIdpDomain: idpDomain, carsiResourceId: resourceId},
        }
    }

    /*carsi 独立开关优先(carsi_allow_register)，未设置回落全局 allow_register*/
    const allowRegister = config.carsi.allowRegister ?? config.allowRegister
    if (!allowRegister) {
        /*当前会话已登录 → 视为主动绑定场景，签发 pendingToken 跳绑定页*/
        if (currentUserCode) {
            const pendingToken = tools.getUUID()
            await redisClient.setValue(carsiPendingPrefix + pendingToken,
                {uid, affiliation, idpDomain, role, resourceId}, config.carsi.pendingExpiresTime || 600)
            return {code: 0, data: {status: 'pending-bind', pendingToken,
                carsiRole: role, carsiIdpDomain: idpDomain, carsiResourceId: resourceId}}
        }
        return {code: 0, data: {status: 'unregistered', uid, role, idpDomain, carsiResourceId: resourceId}}
    }

    const userDetail = await createCarsiUser({uid, affiliation, role, idpDomain})
    return {
        code: 0, msg: '登录成功',
        data: {...userDetail, carsiRole: role, carsiIdpDomain: idpDomain, carsiResourceId: resourceId},
    }
}

/**
 * @description CARSI身份首次登录时建平台账号并建立映射
 * @param {Object} params {uid, affiliation, role, idpDomain}
 * @returns {Promise<Object>} generateToken 返回的用户凭证
 */
async function createCarsiUser({uid, affiliation, role, idpDomain}) {
    const userCode = tools.getUUID()
    const time = new Date()

    const groupCodes = []
    if (role === 'student') groupCodes.push('student')
    else if (role === 'teacher') groupCodes.push('teacher')

    await carsiUserDac.add({uid, userCode, affiliation, idpDomain, role, insertTime: time, updateTime: time})

    try {
        await userInfoDac.add({
            userCode,
            realName: '',
            nickName: '',
            email: '',
            groupCodes,
            insertTime: time,
            updateTime: time,
            status: 0,
        })
    } catch (err) {
        await carsiUserDac.destroyByFilter({uid})
        throw err
    }

    const user = await userInfoDac.getByCode(userCode)
    return await generateToken(user, true)
}

/**
 * @description 前端用于决定是否显示CARSI登录入口
 * @returns {Promise<Object>}
 */
export async function getCarsiConfig() {
    const miss = getCarsiConfigMiss()
    return {code: 0, data: {enabled: !miss, miss}}
}

/**
 * @description 已登录用户绑定 CARSI 身份（支持任一登录方式产生的登录态）
 * schoolUserId 取值优先级：入参手填 > 本校教务对接记录(eduUser)自动带出
 * @param {Object} curUserInfo 当前登录用户
 * @param {String} pendingToken 首登签发的待绑定票据
 * @param {String} [schoolUserIdInput] 手填学号/职工号
 * @returns {Promise<Object>} {code, msg, data}
 */
export async function bindCarsiIdentity(curUserInfo, pendingToken, schoolUserIdInput, overwrite = false) {
    if (!pendingToken) return retSchema.FAIL_CARSI_PARAM_MISS
    const key = carsiPendingPrefix + pendingToken
    const identity = await redisClient.getValue(key)
    if (!identity) return {code: 8003, msg: '绑定票据已过期，请重新发起CARSI登录'}

    /*该 CARSI 身份已绑定其他账号：默认拒绝；overwrite=true 时换绑（pendingToken 即刚完成 CARSI 认证的证明，
      且换绑动作由目标账号登录态显式发起确认，双重凭证）*/
    const existed = await carsiUserDac.getByUid(identity.uid)
    if (existed?.userCode && existed.userCode !== curUserInfo.userCode) {
        if (!overwrite) {
            logger.warn('carsi uid 已绑定其他账号: ' + existed.userCode)
            return {code: 8009, msg: '该CARSI身份已绑定其他账号', data: {boundToOther: true}}
        }
        await carsiUserDac.destroyByFilter({uid: identity.uid})
        logger.info(`carsi 换绑: uid 从 ${existed.userCode} 改绑至 ${curUserInfo.userCode}`)
    }

    const schoolUserId = String(schoolUserIdInput || '').trim()
    const bindBy = 'manual'

    const time = new Date()
    if (existed?.userCode === curUserInfo.userCode) {
        await carsiUserDac.update({schoolUserId, bindBy, updateTime: time}, {uid: identity.uid})
    } else {
        await carsiUserDac.add({uid: identity.uid, userCode: curUserInfo.userCode,
            affiliation: identity.affiliation || '', idpDomain: identity.idpDomain || '', role: identity.role || '',
            schoolUserId, bindBy, insertTime: time, updateTime: time})
    }
    await redisClient.delValue(key)
    return {code: 0, msg: '绑定成功', data: {uid: identity.uid, schoolUserId, bindBy, redirect: identity.redirect || ''}}
}

/**
 * @description 当前账号的 CARSI 绑定状态
 * @param {String} userCode 平台用户标识
 * @returns {Promise<Object>} {code, data:{bound, uid, idpDomain, schoolUserId, bindBy}}
 */
export async function getCarsiBindStatus(userCode) {
    const mapping = await carsiUserDac.getByUserCode(userCode)
    if (!mapping) return {code: 0, data: {bound: false}}
    return {code: 0, data: {bound: true, uid: mapping.uid, idpDomain: mapping.idpDomain || '',
        schoolUserId: mapping.schoolUserId || '', bindBy: mapping.bindBy || ''}}
}

/**
 * @description 解绑当前账号的 CARSI 身份
 * 安全校验：账号若无任何其他登录途径（无密码/手机/邮箱、无教务绑定），解绑后将成失联账号——
 * 默认拒绝（8010），force=true 时仍执行（用户自担，账号本身仍在库）
 * @param {Object} curUserInfo 当前登录用户
 * @param {Boolean} [force=false] 忽略失联校验强制解绑
 * @returns {Promise<Object>} {code, msg, data?}
 */
export async function unbindCarsiIdentity(curUserInfo, force = false) {
    const mapping = await carsiUserDac.getByUserCode(curUserInfo.userCode)
    if (!mapping) return {code: 8003, msg: '当前账号未绑定CARSI身份'}

    if (!force) {
        const user = await userInfoDac.getByCode(curUserInfo.userCode)
        const hasOther = !!(user?.pwd || user?.mobile || user?.email)
        if (!hasOther) {
            return {code: 8010, msg: '该账号尚未设置其他登录方式，解绑后将无法登录；建议先设置密码或绑定手机号', data: {needConfirm: true}}
        }
    }
    await carsiUserDac.destroyByFilter({uid: mapping.uid})
    logger.info('carsi 解绑: userCode=' + curUserInfo.userCode)
    return {code: 0, msg: '解绑成功'}
}
