export const maxFile = 8 * 1024 * 1024;
export const sensitive = /(?:^|[._ -])(?:node_modules|credentials?|secrets?|passwords?|tokens?|id_rsa|id_ed25519|id_dsa|id_ecdsa|env|pem|key|p8|p12|pfx|jks|keystore|npmrc|pypirc|netrc|ssh|aws)(?:[._ -]|$)/i;
export const credential = /-----BEGIN [A-Z0-9 ]{0,60}PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|[sr]k[-_]|AKIA|xox[baprs]-)[\w-]{16,}|(?:\b|_)(?:api[_-]?key|password|(?:access[_-]?)?token|(?:client[_-]?)?secret)["']?\s*[:=]\s*["']?[a-zA-Z0-9_+./=-]{8,}|\bBearer\s+\S{8,}/i;
