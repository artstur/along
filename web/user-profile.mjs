export const PROFILE_VERSION=2;
export const NICKNAME_MAX=24;
export const DEVICE_SCOPE='|';

// Nicknames are scoped to a verified HTTPS origin and user.
export function scopeKey(host,userId) {return `${host}|${userId}`;}

const CONTROL_CHARS=new RegExp('[\\u0000-\\u001f\\u007f]','g');
export function cleanNickname(value) {
  return typeof value==='string'?value.replace(CONTROL_CHARS,'').trim().slice(0,NICKNAME_MAX).replace(/[\uD800-\uDBFF]$/u,'').trimEnd():'';
}

export function readProfile(raw) {
  let value;
  try {value=JSON.parse(raw);} catch {}
  const nicknames={};
  if (value?.version===PROFILE_VERSION) {
    for (const [scope,name] of Object.entries(value.nicknames??{})) {
      if (scope!==DEVICE_SCOPE&&!/^https:\/\/[^|]+\|[^|]+$/.test(scope)) continue;
      const clean=cleanNickname(name);
      if (clean) nicknames[scope]=clean;
    }
  }
  return {version:PROFILE_VERSION,nicknames};
}

export function writeProfile(profile) {return JSON.stringify(profile);}

export function profileNickname(profile,scope) {return profile.nicknames[scope]??'';}

export function adoptProfile(profile,scope) {
  const nickname=profileNickname(profile,DEVICE_SCOPE);
  if (!nickname||scope===DEVICE_SCOPE||profileNickname(profile,scope)) return profile;
  const {[DEVICE_SCOPE]:_pending,...nicknames}=profile.nicknames;
  return {version:PROFILE_VERSION,nicknames:{...nicknames,[scope]:nickname}};
}

export function setNickname(profile,scope,nickname) {
  const clean=cleanNickname(nickname);
  const nicknames={...profile.nicknames};
  if (clean) nicknames[scope]=clean;
  else delete nicknames[scope];
  return {version:PROFILE_VERSION,nicknames};
}
