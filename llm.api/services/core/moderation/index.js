/**
 * @fileOverview 内容审核服务（A-01）：POST /core/moderate/check 的业务实现
 * @module services/core/moderation
 * @description
 * 输入 {text?, fileCode?, scene?}；文本走规则词表（rules.js），图片/文件经 doc.api
 * /file/extract/text 抽文本（含 OCR，尽力而为）后合并审核。返回
 * {pass, labels, suggestion, reason}，上游不可用时 fail-open 返回 pass（影子模式只告警不阻断；
 * 切 fail-closed 时由调用方按 available=false 自行拦截，本服务不藏失败语义）。
 */
import {checkText} from './rules.js'

const MAX_TEXT = 4000

function userInfoHeader(userInfo = {}) {
    const payload = {
        userCode: userInfo.userCode || 'system',
        realName: userInfo.realName || '',
        orgCode: userInfo.orgCode || '',
    }
    return Buffer.from(JSON.stringify(payload)).toString('base64')
}

/**
 * @description 经 doc.api 提取文件文本（含图片 OCR）
 * @returns {Promise<{text:string, viaOcr:boolean}|null>}
 */
async function extractFileText(fileCode, {docApiConfig = {}, userInfo = {}, fetchImpl, timeoutMs = 3000} = {}) {
    const base = String(docApiConfig.baseIntranetUrl || docApiConfig.baseUrl || '').replace(/\/+$/, '')
    if (!base) return null
    const doFetch = fetchImpl || fetch
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
        const res = await doFetch(`${base}/file/extract/text`, {
            method: 'POST',
            headers: {'content-type': 'application/json', 'user-info': userInfoHeader(userInfo)},
            body: JSON.stringify({fileCode}),
            signal: controller.signal,
        })
        const j = await res.json().catch(() => null)
        if (!j || j.code !== 0) return null
        const text = String(j.data?.text || '').slice(0, MAX_TEXT)
        return {text, viaOcr: !!j.data?.viaOcr}
    } catch {
        return null
    } finally {
        clearTimeout(timer)
    }
}

/**
 * @description 内容安全判定（文本 / 文件）
 * @param {Object} p {text?, fileCode?, scene?, userInfo?, deps?}
 * @param {Object} [p.deps] 测试注入：{fetchImpl, docApiConfig}
 * @returns {Promise<Object>} 成功 {code:0,msg:'ok',statusCode:200,data:{pass,labels,suggestion,reason}}；缺参 {code:4001,...}
 */
export async function moderateCheck({text, fileCode, scene, userInfo, deps = {}} = {}) {
    const rawText = typeof text === 'string' ? text.trim().slice(0, MAX_TEXT) : ''
    const fc = typeof fileCode === 'string' ? fileCode.trim().slice(0, 120) : ''
    if (!rawText && !fc) {
        return {code: 4001, msg: '请提供需要检查的文字或图片', statusCode: 200}
    }
    let extracted = ''
    let viaOcr = false
    if (fc) {
        const cfg = deps.docApiConfig || globalThis.llm?.config?.docApiConfig || {}
        const got = await extractFileText(fc, {
            docApiConfig: cfg,
            userInfo,
            fetchImpl: deps.fetchImpl,
            timeoutMs: deps.extractTimeoutMs || 3000,
        })
        if (got) {
            extracted = got.text
            viaOcr = got.viaOcr
        } else {
            try { globalThis.llm?.logger?.warn?.(`内容审核文件提取失败（影子模式放行） scene=${scene || '-'} fileCode=${fc}`) } catch { /* ignore */ }
        }
    }
    const combined = [rawText, extracted].filter(Boolean).join('\n')
    const {labels, suggestion, reason} = checkText(combined)
    return {
        code: 0,
        msg: 'ok',
        statusCode: 200,
        data: {
            pass: suggestion !== 'block',
            labels,
            suggestion,
            reason,
            ...(viaOcr ? {viaOcr: true} : {}),
        },
    }
}

export default {moderateCheck}
