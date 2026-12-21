import {ucenterRequest} from '@/services/request'

export async function getCarsiConfig() {
  return ucenterRequest('/public-bin/carsi/config', {method: 'GET'})
}
/**
 * CARSI 登录入口 URL（micro 为单校直连模式：本部署完成 CARSI 交互，无联盟分发）
 */
export function getCarsiLoginUrl(): string {
  // @ts-ignore
  return UCENTER_API_BASE + '/public-bin/carsi/login'
}

/** 绑定 CARSI 身份（登录态下调用；overwrite=已绑他人时的换绑确认） */
export async function bindCarsiIdentity(pendingToken: string, schoolUserId?: string, overwrite = false) {
  return ucenterRequest('/core/user/cur/carsi/bind', {
    method: 'POST',
    data: {pendingToken, schoolUserId: schoolUserId || '', overwrite},
  })
}

/** 解绑当前账号的 CARSI 身份（force=true 忽略"无其他登录方式"保护） */
export async function unbindCarsiIdentity(force = false) {
  return ucenterRequest('/core/user/cur/carsi/unbind', {
    method: 'POST',
    data: {force},
  })
}

/** 当前账号 CARSI 绑定状态 */
export async function getCarsiBindStatus() {
  return ucenterRequest('/core/user/cur/carsi/bind-status', {method: 'GET'})
}
