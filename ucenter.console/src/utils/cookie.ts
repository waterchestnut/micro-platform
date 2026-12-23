/**
 * 设置cookie
 * @param {String} cookieName cookie的name
 * @param {String} cookieVal cookie的value
 * @param {Number} [expiresTime] cookie的过期时间（单位：分钟）
 * @param {String} [path] cookie路径
 */
export function setCookie(cookieName: string, cookieVal: string, expiresTime?: number, path?: string) {
  let d = new Date();
  // @ts-ignore
  d.setTime(d.getTime() + expiresTime * 60 * 1000);
  let expires = 'expires=' + d.toUTCString();
  let pathStr = path ? 'path=' + path : 'path=/';

  document.cookie = cookieName + '=' + cookieVal + ';' + expires + ';' + pathStr;
}

/**
 * 获取cookie
 * @param {String} cookieName cookie的name
 * @return {String} cookie的value
 */
export function getCookie(cookieName: string): string {
  if (document.cookie.length > 0) {
    let cStart = document.cookie.indexOf(cookieName + '=');
    if (cStart !== -1) {
      cStart = cStart + cookieName.length + 1;
      let cEnd = document.cookie.indexOf(';', cStart);
      if (cEnd === -1) cEnd = document.cookie.length;
      let val = document.cookie.substring(cStart, cEnd);
      if (val) {
        val = decodeURIComponent(val);
      }
      return val;
    }
  }
  return '';
}

/** 登录态 cookie 名（与 ucenter.api setCookie/clearCookie 口径一致） */
const AUTH_COOKIE_NAMES = ['param-accessToken', 'param-refreshToken'];

/**
 * 清除本站点 host-only 登录 cookie（同步 xxzx ucenter.console 12-23 顶号案修复）。
 * setCookie 直写不带 domain 会滞留 host-only 旧 token，登出跨主机清不掉，
 * 父域回调新 token 被同名 host-only（RFC 排序在前）遮蔽 → 登录仍是退出前用户。
 */
export function clearHostOnlyAuthCookies() {
  for (const name of AUTH_COOKIE_NAMES) {
    try {
      document.cookie = name + '=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
    } catch {
      /* 隐私模式静默降级 */
    }
  }
}

/** 末两段父域（对齐 ucenter.api commonCookie.deriveCookieDomain 推导）；不可推导返回空串 */
function deriveParentDomain(): string {
  const parts = window.location.hostname.split('.');
  if (parts.length >= 3 && /^[a-zA-Z]{2,}$/.test(parts[parts.length - 1])) {
    return '.' + parts.slice(-2).join('.');
  }
  return '';
}

/**
 * 写登录 cookie 到父域（session 级，与服务端 cookieOpts 同域规则），先清同名 host-only，
 * 保证本站点不再出现 host-only/父域双份残留。
 */
export function setSharedAuthCookie(cookieName: string, cookieVal: string) {
  document.cookie = cookieName + '=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT';
  const domain = deriveParentDomain();
  const scope = domain ? '; path=/; domain=' + domain : '; path=/';
  document.cookie = cookieName + '=' + encodeURIComponent(cookieVal) + scope;
}
