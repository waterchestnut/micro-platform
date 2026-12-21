/**
 * @fileOverview CARSI SP 接入自检：打印四项注册信息、私钥加载与加解密自检结果、缺失的配置项
 * 用法：
 *   node scripts/carsi_key_check.js
 * @module scripts/carsi_key_check
 */

import './loadEnv.js'
import '../init.js'
import {getCarsiPublicKeyPem, selfTestCarsiKey} from '../services/carsi/carsiRsa.js'
import {getCarsiConfigMiss} from '../services/carsi/carsiLogin.js'

const config = ucenter.config
const carsi = config.carsi || {}
const publicKey = getCarsiPublicKeyPem()

console.log('==== CARSI SP 注册信息（提交给CARSI会员自服务） ====')
console.log(`Client ID    : ${carsi.clientId || '（未设置 env carsi_client_id）'}`)
console.log(`Client Secret: ${carsi.clientSecret ? `${carsi.clientSecret.length}位，已设置（长度需≤30）` : '（未设置 env carsi_client_secret）'}`)
console.log(`Redirect URI : ${carsi.redirectUri || '（未设置 env carsi_redirect_uri）'}`)
console.log('Public Key   :')
console.log(publicKey || '（私钥不可用，无法导出公钥）')

console.log('\n==== 自检 ====')
console.log(`私钥来源     : ${carsi.privateKey ? 'env:carsi_private_key' : (carsi.privateKeyFile || 'conf/carsi_private_key.pem')}`)
console.log(`加解密自检   : ${selfTestCarsiKey() ? 'PASS' : 'FAIL'}`)
console.log(`配置缺失项   : ${getCarsiConfigMiss() || '无（CARSI登录已就绪）'}`)

console.log('\n==== 端点（按 client_id 推导） ====')
const id = carsi.clientId || '{client_id}'
console.log(`预上线 authorize: https://spoauth2pre.carsi.edu.cn/api/authorize`)
console.log(`预上线 token    : https://spoauth2pre.carsi.edu.cn/api/token`)
console.log(`预上线 resource : https://spoauth2pre.carsi.edu.cn/api/resource`)
console.log(`线上   authorize: https://sp-${id}.carsi.edu.cn/api/authorize`)
console.log(`线上   token    : https://sp-${id}.carsi.edu.cn/api/token`)
console.log(`线上   resource : https://sp-${id}.carsi.edu.cn/api/resource`)
process.exit(0)
