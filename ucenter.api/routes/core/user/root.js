import * as userInfoService from '../../../services/core/userInfo.js'
import {getPageListResSwaggerSchema, getResSwaggerSchema} from '../../../daos/swaggerSchema/responseHandler.js'
import {deleteBigField} from '../../../services/core/userUtils.js'
import {assignUserInfo} from '../../../services/auth/index.js'
import retSchema from '../../../daos/retSchema.js'
import {getUserPrivs} from '../../../services/core/userInfo.js'
import * as smsLoginService from '../../../services/sms/smsLogin.js'
import * as emailLoginService from '../../../services/email/emailLogin.js'
import * as wechatService from '../../../services/wechat/wechatLogin.js'
import * as carsiService from '../../../services/carsi/carsiLogin.js'

export default async function (fastify, opts) {
    const userSchema = {$ref: 'fullParamModels#/properties/UserInfo'}

    fastify.get('/cur', {
        schema: {
            description: '当前用户信息接口，可通过此接口验证token是否有效',
            summary: '当前登录用户信息',
            tags: ['user'],
            response: {
                default: {
                    ...getResSwaggerSchema({$ref: 'fullParamModels#/properties/UserInfoWithToken'})
                }
            }
        }
    }, async function (request, reply) {
        if (!request.userInfo && !request.reqParams.accessToken) {
            return {...retSchema.FAIL_TOKEN_NO_REDIRECT}
        }
        if (!request.userInfo) {
            await assignUserInfo(request.reqParams, request)
        }
        if (!request.userInfo) {
            return {...retSchema.FAIL_TOKEN_NO_REDIRECT}
        }
        if (!request.userInfo.privs?.length) {
            request.userInfo.privs = await getUserPrivs(request.userInfo.userCode)
        }
        return deleteBigField(request.userInfo)
    })

    fastify.post('/list', {
        schema: {
            description: '获取用户列表',
            summary: '用户列表',
            body: {
                type: 'object',
                properties: {
                    filter: {type: 'object'},
                    pageIndex: {type: 'number'},
                    pageSize: {type: 'number'},
                    options: {
                        type: 'object',
                        properties: {
                            total: {type: 'number', description: '已知总数'},
                            sort: {
                                type: 'object',
                                description: '1:正序，-1：倒序',
                                additionalProperties: {type: 'number', enum: [1, -1]}
                            },
                        }
                    }
                }
            },
            tags: ['user-ipmi'],
            response: {
                default: {...getPageListResSwaggerSchema(userSchema)}
            }
        }
    }, async function (request, reply) {
        return await userInfoService.getUserList(request.reqParams.filter, request.reqParams.pageIndex, request.reqParams.pageSize, request.reqParams.options)
    })

    const profileSchema = {
        type: 'object',
        properties: {
            realName: {type: 'string', description: '真实姓名'},
            nickName: {type: 'string', description: '昵称'},
            avatarUrl: {type: 'string', description: '头像URL'},
            nation: {type: 'string', description: '民族'},
            politics: {type: 'string', description: '政治面貌'},
            birthday: {type: 'string', format: 'date', description: '生日，格式：YYYY-MM-DD'},
            gender: {type: 'number', enum: [0, 1, 2], description: '性别：0-未定义, 1-男性, 2-女性'},
            degree: {type: 'number', enum: [0, 1, 2, 3, 4], description: '学历：0-未设置, 1-专科, 2-本科, 3-硕士, 4-博士'},
        }
    }

    fastify.post('/cur/profile', {
        schema: {
            description: '修改个人信息',
            summary: '修改个人信息',
            body: profileSchema,
            tags: ['user'],
            response: {
                default: {...getResSwaggerSchema()}
            }
        }
    }, async function (request, reply) {
        if (!request.userInfo) {
            return {...retSchema.FAIL_TOKEN_NO_REDIRECT}
        }
        const userCode = request.userInfo.userCode
        return await userInfoService.updateUserInfo(userCode, request.reqParams, 0)
    })

    fastify.post('/cur/mobile', {
        schema: {
            description: '更换登录手机号',
            summary: '更换登录手机号',
            body: {
                type: 'object',
                properties: {
                    mobile: {type: 'string', description: '新手机号'},
                    smsCode: {type: 'string', description: '短信验证码'}
                },
                required: ['mobile', 'smsCode']
            },
            tags: ['user'],
            response: {
                default: {...getResSwaggerSchema()}
            }
        }
    }, async function (request, reply) {
        if (!request.userInfo) {
            return {...retSchema.FAIL_TOKEN_NO_REDIRECT}
        }
        const userCode = request.userInfo.userCode
        return await smsLoginService.updateMobile(request.reqParams, userCode, 0)
    })

    fastify.post('/cur/email', {
        schema: {
            description: '更换登录邮箱',
            summary: '更换登录邮箱',
            body: {
                type: 'object',
                properties: {
                    email: {type: 'string', description: '新邮箱'},
                    emailCode: {type: 'string', description: '邮箱验证码'}
                },
                required: ['email', 'emailCode']
            },
            tags: ['user'],
            response: {
                default: {...getResSwaggerSchema()}
            }
        }
    }, async function (request, reply) {
        if (!request.userInfo) {
            return {...retSchema.FAIL_TOKEN_NO_REDIRECT}
        }
        const userCode = request.userInfo.userCode
        return await emailLoginService.updateEmail(request.reqParams, userCode, 0)
    })

    fastify.get('/cur/wechat/bind-status', {
        schema: {
            description: '查询当前用户微信绑定状态',
            summary: '微信绑定状态',
            tags: ['user'],
            response: {
                default: {
                    ...getResSwaggerSchema({
                        type: 'object',
                        properties: {
                            bound: {type: 'boolean', description: '是否已绑定'},
                            nickName: {type: 'string', description: '微信昵称'},
                            avatarUrl: {type: 'string', description: '微信头像'}
                        }
                    })
                }
            }
        }
    }, async function (request, reply) {
        if (!request.userInfo) {
            return {...retSchema.FAIL_TOKEN_NO_REDIRECT}
        }
        return await wechatService.getWechatBindStatus(request.userInfo.userCode)
    })

    fastify.post('/cur/wechat/bind-url', {
        schema: {
            description: '获取绑定微信的二维码（需登录态）',
            summary: '获取微信绑定二维码',
            tags: ['user'],
            response: {
                default: {
                    ...getResSwaggerSchema({
                        type: 'object',
                        properties: {
                            authUrl: {type: 'string', description: '微信授权URL'},
                            state: {type: 'string', description: '绑定状态标识'},
                            expiresIn: {type: 'number', description: '过期时间(毫秒)'}
                        }
                    })
                }
            }
        }
    }, async function (request, reply) {
        if (!request.userInfo) {
            return {...retSchema.FAIL_TOKEN_NO_REDIRECT}
        }
        return await wechatService.getWechatAuthUrl(request.userInfo.userCode)
    })


    fastify.get('/cur/carsi/bind-status', {
        schema: {
            description: '查询当前用户CARSI绑定状态（含本校教务ID）',
            summary: 'CARSI绑定状态',
            tags: ['user'],
            response: {
                default: {
                    ...getResSwaggerSchema({
                        type: 'object',
                        properties: {
                            bound: {type: 'boolean', description: '是否已绑定'},
                            uid: {type: 'string', description: 'CARSI持久化用户标识'},
                            idpDomain: {type: 'string', description: '所属学校域名'},
                            schoolUserId: {type: 'string', description: '本校教务用户ID'},
                            bindBy: {type: 'string', description: '绑定方式: edu-auto/manual'}
                        }
                    })
                }
            }
        }
    }, async function (request, reply) {
        if (!request.userInfo) {
            return {...retSchema.FAIL_TOKEN_NO_REDIRECT}
        }
        return await carsiService.getCarsiBindStatus(request.userInfo.userCode)
    })

    fastify.post('/cur/carsi/bind', {
        schema: {
            description: '绑定CARSI身份（pendingToken 由联盟分发首登签发；schoolUserId 缺省自动取教务对接记录）',
            summary: '绑定CARSI身份',
            body: {
                type: 'object',
                properties: {
                    pendingToken: {type: 'string', description: '首登待绑定票据'},
                    schoolUserId: {type: 'string', description: '学号/职工号（可空，教务登录后自动带出）'},
                    overwrite: {type: 'boolean', description: '已绑其他账号时是否换绑到当前账号（需前端二次确认）'}
                },
                required: ['pendingToken']
            },
            tags: ['user'],
            response: {
                default: {
                    ...getResSwaggerSchema({
                        type: 'object',
                        properties: {
                            uid: {type: 'string', description: 'CARSI持久化用户标识'},
                            schoolUserId: {type: 'string', description: '已绑定的本校教务ID'},
                            bindBy: {type: 'string', description: '绑定方式'},
                            redirect: {type: 'string', description: '发起时携带的回跳地址'}
                        }
                    })
                }
            }
        }
    }, async function (request, reply) {
        if (!request.userInfo) {
            return {...retSchema.FAIL_TOKEN_NO_REDIRECT}
        }
        return await carsiService.bindCarsiIdentity(request.userInfo,
            request.reqParams.pendingToken, request.reqParams.schoolUserId, !!request.reqParams.overwrite)
    })

    fastify.post('/cur/carsi/unbind', {
        schema: {
            description: '解绑当前账号的CARSI身份（无其他登录途径时默认拒绝，force强制）',
            summary: '解绑CARSI身份',
            body: {
                type: 'object',
                properties: {
                    force: {type: 'boolean', description: '忽略失联校验强制解绑'}
                }
            },
            tags: ['user'],
            response: {default: {...getResSwaggerSchema()}}
        }
    }, async function (request, reply) {
        if (!request.userInfo) {
            return {...retSchema.FAIL_TOKEN_NO_REDIRECT}
        }
        return await carsiService.unbindCarsiIdentity(request.userInfo, !!request.reqParams.force)
    })
    fastify.post('/cur/wechat/unbind', {
        schema: {
            description: '解除当前用户的微信绑定',
            summary: '解除微信绑定',
            tags: ['user'],
            response: {
                default: {...getResSwaggerSchema()}
            }
        }
    }, async function (request, reply) {
        if (!request.userInfo) {
            return {...retSchema.FAIL_TOKEN_NO_REDIRECT}
        }
        return await wechatService.unbindWechat(request.userInfo.userCode)
    })

}
