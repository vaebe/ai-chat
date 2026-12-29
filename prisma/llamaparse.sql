-- 未保存个人 Key 的账号默认使用站点。credential 以明文 JSON 保存 Key、项目 ID 和组织 ID。
CREATE TABLE IF NOT EXISTS llamaparse_settings (
  "userId" text PRIMARY KEY,
  source text NOT NULL CHECK (source IN ('site', 'personal')),
  last4 text NOT NULL CHECK (length(last4) = 4),
  credential text NOT NULL
);
