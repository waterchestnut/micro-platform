/**
 * @fileOverview 海外图像族解析（A-09）：oversea-image-* 走 openai 兼容 chat 端点返回图片 markdown，解析成 b64
 * @module services/core/overseaImage
 * @description
 * 口径：
 * - relay_image_*（images/generations）原路不动；relay_oversea_image_* 走 chat 端点，content 里是
 *   `![x](data:image/png;base64,...)` 或 `![x](https://...)` 两种形态；
 * - data URI 直接取 base64；http(s) URL 下载后转 base64（返回形状与 images/generations 对齐，调用方无感）；
 * - 解析不到图片如实失败（不回假图）。
 */

export const IMAGE_MODEL_KEYS = ['relay_image_pro', 'relay_image_flash', 'relay_image_low']
export const OVERSEA_IMAGE_KEYS = ['relay_oversea_image_pro', 'relay_oversea_image_flash', 'relay_oversea_image_low']

export function isOverseaImageModel(key) {
    return OVERSEA_IMAGE_KEYS.includes(key)
}

/**
 * @description 档位 key 归一：image 族与 oversea_image 族白名单原样保留，其余回落 flash
 * @param {String} llmModel 请求传入的档位 key
 * @returns {String} 生效的档位 key
 */
export function pickImageModelKey(llmModel) {
    if (IMAGE_MODEL_KEYS.includes(llmModel) || OVERSEA_IMAGE_KEYS.includes(llmModel)) return llmModel
    return 'relay_image_flash'
}

const DATA_URI_RE = /!\[[^\]]*\]\(\s*data:image\/[a-zA-Z0-9.+-]+;base64,([A-Za-z0-9+/=\s]+?)\s*\)/
const HTTP_URL_RE = /!\[[^\]]*\]\(\s*(https?:\/\/[^)\s]+)\s*\)/

/**
 * @description 从 chat 返回文本里抽图片：优先 data URI（直接出 b64），否则 http(s) 链接
 * @param {String} content chat 返回文本
 * @returns {{b64:String}|{url:String}|null}
 */
export function parseImageMarkdown(content) {
    const text = String(content || '')
    const data = text.match(DATA_URI_RE)
    if (data) {
        const b64 = String(data[1] || '').replace(/\s+/g, '')
        if (b64) return {b64}
    }
    const url = text.match(HTTP_URL_RE)
    if (url) return {url: url[1]}
    return null
}

/**
 * @description 图片链接 → base64（失败返回 null）
 * @param {String} url 图片地址
 * @param {Object} [deps] {fetchImpl, timeoutMs} 可注入便于测试
 */
export async function fetchImageAsB64(url, {fetchImpl = fetch, timeoutMs = 30000} = {}) {
    try {
        const res = await fetchImpl(url, {signal: AbortSignal.timeout(timeoutMs)})
        if (!res?.ok) return null
        const buf = Buffer.from(await res.arrayBuffer())
        return buf.length ? buf.toString('base64') : null
    } catch {
        return null
    }
}

/**
 * @description chat 返回文本 → b64（data URI 直接取；URL 下载转；失败 null）
 * @param {String} content chat 返回文本
 * @param {Object} [deps] {fetchImpl, timeoutMs}
 */
export async function imageFromMarkdown(content, deps = {}) {
    const got = parseImageMarkdown(content)
    if (!got) return null
    if (got.b64) return got.b64
    return await fetchImageAsB64(got.url, deps)
}

/**
 * @description chat completion content（string 或 [{type:'text',text}]）→ 纯文本
 * @param {*} content choices[0].message.content
 * @returns {String}
 */
export function contentToText(content) {
    if (typeof content === 'string') return content
    if (Array.isArray(content)) return content.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('\n')
    return ''
}
