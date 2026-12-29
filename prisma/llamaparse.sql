-- 未保存个人 Key 的账号没有记录，默认使用站点。切回站点时保留加密凭据。
CREATE TABLE IF NOT EXISTS llamaparse_settings (
  "userId" text PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('site', 'personal')),
  last4 text NOT NULL CHECK (length(last4) = 4),
  credential text NOT NULL
);
