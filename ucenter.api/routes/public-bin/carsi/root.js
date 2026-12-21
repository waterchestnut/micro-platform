/**
 * @fileOverview CARSI 教育联邦认证 OAuth2 接口
 * @author
 * @module
 */

import * as carsiService from '../../../services/carsi/carsiLogin.js'
import {assignUserInfo as carsiAssignUserInfo} from '../../../services/auth/index.js'
import {cookieOpts} from '../../client-proxy/oauth.js'
import {getResSwaggerSchema} from '../../../daos/swaggerSchema/responseHandler.js'

const config = ucenter.config
const logger = ucenter.logger

export const autoPrefix = '/public-bin/carsi'

/**
 * @description resource_id 只有落在 carsi_resource_allow_hosts 白名单内的 https 地址才允许直接跳转，
 * 其余一律当业务自定义串交给前端处理，避免CARSI带回的参数被用作开放重定向
 * @param {String} resourceId CARSI原样带回的 resource_id
 * @returns {String} 可跳转的URL，不允许则返回空串
 */
function pickRedirectUrl(resourceId) {
    if (!resourceId) return ''
    let url
    try {
        url = new URL(resourceId)
    } catch (err) {
        return ''
    }
    if (url.protocol !== 'https:') return ''
    const allow = config.carsi.resourceAllowHosts || []
    if (!allow.length) return ''
    const host = url.hostname.toLowerCase()
    return allow.some(item => host === item || host.endsWith('.' + item)) ? url.toString() : ''
}

export default async function (fastify, opts) {

    fastify.get('/login', {
        schema: {
            description: 'CARSI OAuth登录跳转',
            summary: 'CARSI登录',
            querystring: {
                type: 'object',
                properties: {
                    resource_id: {type: 'string', description: '可选，登录后回到的地址或业务自定义串'}
                }
            },
            tags: ['public-bin', 'carsi'],
            response: {default: {...getResSwaggerSchema()}}
        }
    }, async function (request, reply) {
        const loginUrl = await carsiService.getCarsiLoginUrl(request.reqParams.resource_id)
        if (loginUrl) {
            return reply.redirect(loginUrl)
        }
        return reply.type('text/html').send('<html><body style="text-align:center;padding-top:80px"><p style="color:red">CARSI登录未配置</p></body></html>')
    })

    fastify.get('/callback', {
        schema: {
            description: 'CARSI OAuth回调',
            summary: 'CARSI回调',
            querystring: {
                type: 'object',
                properties: {
                    code: {type: 'string', description: '授权码'},
                    state: {type: 'string', description: '状态标识'}
                },
                required: ['code', 'state']
            },
            tags: ['public-bin', 'carsi'],
            response: {default: {...getResSwaggerSchema()}}
        }
    }, async function (request, reply) {
        /*当前会话感知：已登录账号与映射不一致/未注册时走绑定页(换绑/主动绑定)*/
        let currentUserCode = ''
        try {
            const token = (request.cookies && request.cookies['param-accessToken']) || request.reqParams.accessToken || ''
            if (token) {
                await carsiAssignUserInfo({accessToken: token}, request)
                currentUserCode = request.userInfo?.userCode || ''
            }
        } catch (e) {
            /*会话解析失败按未登录处理*/
        }
        const result = await carsiService.handleCarsiCallback(request.reqParams.code, request.reqParams.state, currentUserCode)

        if (result.code === 0 && result.data?.status === 'pending-bind') {
            const bindPage = config.carsi.bindPage
            if (!/^https?:\/\//.test(bindPage || '')) {
                return reply.type('text/html')
                    .send('<html><body style="text-align:center;padding-top:80px"><p style="color:red">部署未完成：CARSI 绑定页地址（carsi_bindPage）未配置为完整 URL</p></body></html>')
            }
            return reply.redirect(bindPage + (bindPage.includes('?') ? '&' : '?') + 'pending=' + encodeURIComponent(result.data.pendingToken))
        }


        if (result.code === 0 && !result.data?.status) {
            const userInfo = result.data
            reply
                .setCookie('param-accessToken', userInfo.accessToken, cookieOpts(request))
                .setCookie('param-refreshToken', userInfo.refreshToken || '', cookieOpts(request))

            /*带合法 resource_id 时直接回跳（整页流程），否则维持弹窗 + postMessage 流程*/
            const redirectUrl = pickRedirectUrl(userInfo.carsiResourceId)
            if (redirectUrl) {
                return reply.redirect(redirectUrl)
            }

            return reply.type('text/html')
                .send('<html><body style="text-align:center;padding-top:80px;font-family:sans-serif"><p style="font-size:18px">登录成功</p><script>if(window.opener){window.opener.postMessage({type:"carsiLogin",success:true,carsiRole:"' + (userInfo.carsiRole || '') + '",carsiIdpDomain:"' + (userInfo.carsiIdpDomain || '') + '"},"*")}setTimeout(function(){window.close()},800)</script></body></html>')
        }

        if (result.data?.status === 'unregistered') {
            reply.type('text/html')
                .send('<html><body style="text-align:center;padding-top:80px;font-family:sans-serif"><p style="color:red;font-size:16px">该CARSI账号尚未开通平台账号（自动建号未启用），请联系管理员</p><script>if(window.opener){window.opener.postMessage({type:"carsiLogin",success:false,unregistered:true},"*")}setTimeout(function(){window.close()},2000)</script></body></html>')
            return
        }

        reply.type('text/html')
            .send('<html><body style="text-align:center;padding-top:80px;font-family:sans-serif"><p style="color:red">登录失败：' + (result.msg || '') + '</p><script>if(window.opener){window.opener.postMessage({type:"carsiLogin",success:false},"*")}setTimeout(function(){window.close()},2000)</script></body></html>')
    })


    fastify.get('/config', {
        schema: {
            description: '获取CARSI登录配置状态（miss字段指出缺哪个env，便于部署自查）',
            summary: 'CARSI配置',
            tags: ['public-bin', 'carsi'],
            response: {
                default: {
                    ...getResSwaggerSchema({
                        type: 'object',
                        properties: {
                            enabled: {type: 'boolean', description: 'CARSI登录是否已配置'},
                            miss: {type: 'string', description: '缺失的配置项env名，齐备时为空串'}
                        }
                    })
                }
            }
        }
    }, async function (request, reply) {
        return await carsiService.getCarsiConfig()
    })
}
