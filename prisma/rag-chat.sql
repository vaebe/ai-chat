-- 本地设计，待在隔离库核对 Prisma 基线后与 knowledge.sql 一同纳入迁移。
-- 范围按会话一对一扩展，保留已有会话表和未选库会话的默认行为。
CREATE TABLE IF NOT EXISTS conversation_scope (
  "conversationId" text PRIMARY KEY REFERENCES ai_conversation(id) ON DELETE CASCADE,
  "userId" text NOT NULL,
  "knowledgeMode" text NOT NULL,
  "scopeRevision" integer NOT NULL CHECK ("scopeRevision" >= 0),
  "needsReselection" boolean NOT NULL DEFAULT false,
  UNIQUE ("userId","conversationId")
);

-- 第一阶段已建表时同步放宽旧的模式约束。迁移时与其余变更放在同一事务内执行。
ALTER TABLE conversation_scope DROP CONSTRAINT IF EXISTS "conversation_scope_knowledgeMode_check";
ALTER TABLE conversation_scope ADD CONSTRAINT "conversation_scope_knowledgeMode_check"
  CHECK ("knowledgeMode" IN ('off','strict','mixed'));

CREATE TABLE IF NOT EXISTS conversation_knowledge_base (
  "conversationId" text NOT NULL, "userId" text NOT NULL, "baseId" text NOT NULL,
  PRIMARY KEY ("conversationId","baseId"),
  FOREIGN KEY ("userId","conversationId") REFERENCES conversation_scope ("userId","conversationId") ON DELETE CASCADE,
  FOREIGN KEY ("userId","baseId") REFERENCES knowledge_base ("userId",id)
);
CREATE INDEX IF NOT EXISTS conversation_base_owner ON conversation_knowledge_base ("userId","baseId");

-- 停止请求可能比聊天 POST 先到。只记录轮次键，认领时消费，未到达的请求由定时任务清理。
CREATE TABLE IF NOT EXISTS pending_turn_cancel (
  "userId" text NOT NULL,
  "conversationId" text NOT NULL REFERENCES ai_conversation(id) ON DELETE CASCADE,
  "turnId" text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("userId","conversationId","turnId")
);
CREATE INDEX IF NOT EXISTS pending_turn_cancel_age ON pending_turn_cancel ("createdAt");

CREATE TABLE IF NOT EXISTS usage_reservation (
  "userId" text NOT NULL, operation text NOT NULL, "requestId" text NOT NULL,
  reserved integer NOT NULL CHECK (reserved > 0), actual integer CHECK (actual >= 0),
  status text NOT NULL CHECK (status IN ('reserved','settled','released','unknown')),
  "createdAt" timestamptz NOT NULL DEFAULT now(), "expiresAt" timestamptz NOT NULL,
  PRIMARY KEY ("userId",operation,"requestId")
);
CREATE INDEX IF NOT EXISTS usage_per_day ON usage_reservation ("createdAt","userId");

-- 每个会话至多一个可复用的同范围摘要。原文、工具输出和回答不复制到摘要表。
CREATE TABLE IF NOT EXISTS conversation_summary (
  "conversationId" text PRIMARY KEY REFERENCES ai_conversation(id) ON DELETE CASCADE,
  "userId" text NOT NULL, "scopeRevision" integer NOT NULL,
  "throughId" text NOT NULL REFERENCES ai_message(id) ON DELETE CASCADE,
  "sourceKey" text NOT NULL, "versionIds" text[] NOT NULL DEFAULT '{}',
  content text NOT NULL, "updatedAt" timestamptz NOT NULL DEFAULT now()
);
