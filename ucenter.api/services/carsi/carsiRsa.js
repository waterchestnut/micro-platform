/**
 * @fileOverview CARSI SP(OAuth) 专用RSA解密
 * CARSI 的 /api/resource 接口返回的属性值（carsi-persistent-uid / carsi-affiliation / resource_id）
 * 是用 SP 提交给 CARSI 的 RSA 公钥加密（RSAES-PKCS1-v1.5）后再做 BASE64 编码的，SP 必须用配对私钥解密。
 * 注意：Node 22 起 crypto.privateDecrypt 不再支持 RSA_PKCS1_PADDING（OpenSSL3 把 PKCS1 私钥运算移出默认provider），
 * 因此这里用 RSA_NO_PADDING 取出 EMSA 块，再自行剥离 PKCS#1 v1.5 填充，并按密钥长度分段拼接。
 * @author menglb
 * @module services/carsi/carsiRsa
 */

import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

const logger = ucenter.logger
const config = ucenter.config

/** 私钥缓存，避免每次请求都读盘/重建 KeyObject */
let cachedKey = null
/** 缓存对应的来源标识（env 或文件路径），配置来源变化时失效 */
let cachedSource = ''

/**
 * @description 获取CARSI解密用私钥，优先取 env 内联 PEM，其次取配置文件
 * @returns {crypto.KeyObject|null} 私钥，加载失败返回 null
 */
export function getCarsiPrivateKey() {
    const carsi = config.carsi || {}
    const inline = (carsi.privateKey || '').trim()
    const file = carsi.privateKeyFile || 'conf/carsi_private_key.pem'
    const source = inline ? 'env:carsi_private_key' : file
    if (cachedKey && cachedSource === source) {
        return cachedKey
    }
    try {
        const pem = inline || fs.readFileSync(path.isAbsolute(file) ? file : ucenter.baseDir + file, 'utf8')
        const key = crypto.createPrivateKey(pem)
        if (key.asymmetricKeyType !== 'rsa') {
            throw new Error(`密钥类型应为rsa，实际为${key.asymmetricKeyType}`)
        }
        if (key.asymmetricKeyDetails.modulusLength < 2048) {
            logger.error(`CARSI私钥长度仅${key.asymmetricKeyDetails.modulusLength}位，CARSI要求至少2048位（建议4096）`)
        }
        cachedKey = key
        cachedSource = source
        return cachedKey
    } catch (err) {
        logger.error(`CARSI私钥加载失败(${source}):`, err)
        return null
    }
}

/**
 * @description 读取SP公钥PEM（提交给CARSI的那份），用于核对与文档生成
 * @returns {String} 公钥PEM内容，失败返回空串
 */
export function getCarsiPublicKeyPem() {
    try {
        const key = getCarsiPrivateKey()
        if (!key) return ''
        return crypto.createPublicKey(key).export({type: 'spki', format: 'pem'}).toString().trim()
    } catch (err) {
        logger.error('CARSI公钥导出失败:', err)
        return ''
    }
}

/**
 * @description 剥离 RSAES-PKCS1-v1.5 填充块：0x00 0x02 <非零随机>=8字节 0x00 <数据>
 * @param {Buffer} block 定长 k 字节的原始块
 * @param {Number} k 密钥字节数
 * @returns {Buffer} 明文片段
 */
function unpadPkcs1(block, k) {
    if (block.length !== k) {
        throw new Error(`解密块长度${block.length}与密钥长度${k}不一致`)
    }
    if (block[0] !== 0x00 || block[1] !== 0x02) {
        throw new Error('PKCS1填充头不正确（期望 0x00 0x02）')
    }
    let sep = -1
    for (let i = 2; i < block.length; ++i) {
        if (block[i] === 0x00) {
            sep = i
            break
        }
    }
    /*填充串至少8字节，sep<10 说明结构非法（Bleichenbacher 类探测的常见畸形输入）*/
    if (sep < 10) {
        throw new Error('PKCS1填充分隔符位置不合法')
    }
    return block.subarray(sep + 1)
}

/**
 * @description 解密CARSI返回的单个属性值
 * @param {String} cipherB64 BASE64编码的密文（可能由多段拼接）
 * @returns {String|null} 明文；空值返回空串，解密失败返回 null（便于调用方区分"没有该属性"与"解密失败"）
 */
export function decryptCarsiField(cipherB64) {
    if (!cipherB64) {
        return ''
    }
    const key = getCarsiPrivateKey()
    if (!key) {
        logger.error('CARSI属性解密失败：私钥未配置')
        return null
    }
    const k = key.asymmetricKeyDetails.modulusLength / 8
    let cipher
    try {
        cipher = Buffer.from(String(cipherB64).replace(/\s/g, ''), 'base64')
    } catch (err) {
        logger.error('CARSI密文不是合法BASE64:', err)
        return null
    }
    if (!cipher.length || cipher.length % k !== 0) {
        logger.error(`CARSI密文长度异常：${cipher.length}字节，应为${k}的整数倍（${k * 8}位密钥）`)
        return null
    }
    const parts = []
    try {
        for (let i = 0; i < cipher.length; i += k) {
            const raw = crypto.privateDecrypt(
                {key, padding: crypto.constants.RSA_NO_PADDING},
                cipher.subarray(i, i + k))
            parts.push(unpadPkcs1(raw, k))
        }
    } catch (err) {
        logger.error('CARSI属性解密失败（请核对提交给CARSI的公钥与服务器私钥是否配对）:', err)
        return null
    }
    return Buffer.concat(parts).toString('utf8')
}

/**
 * @description 私钥自检：用配对公钥做 PKCS1 加密再走本模块解密，验证密钥与解密实现可用
 * @returns {Boolean} 自检是否通过
 */
export function selfTestCarsiKey() {
    const key = getCarsiPrivateKey()
    if (!key) {
        return false
    }
    const pub = crypto.createPublicKey(key)
    const k = key.asymmetricKeyDetails.modulusLength / 8
    const plain = `carsi-selftest-${Date.now()}-${k}`
    try {
        const cipher = crypto.publicEncrypt({key: pub, padding: crypto.constants.RSA_PKCS1_PADDING}, Buffer.from(plain))
        /*多段场景自证：拼一段等长密文，验证分段循环逻辑*/
        const multi = Buffer.concat([cipher, cipher])
        const decoded = decryptCarsiField(multi.toString('base64'))
        return decoded === plain + plain
    } catch (err) {
        logger.error('CARSI密钥自检异常:', err)
        return false
    }
}
