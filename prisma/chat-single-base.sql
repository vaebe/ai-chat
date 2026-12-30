-- 仅在切换事务内执行。先暂停写入、按依赖顺序清空旧聊天，再执行本文件并核对保留数据。
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM conversation_summary)
     OR EXISTS (SELECT 1 FROM conversation_knowledge_base)
     OR EXISTS (SELECT 1 FROM pending_turn_cancel)
     OR EXISTS (SELECT 1 FROM ai_message)
     OR EXISTS (SELECT 1 FROM conversation_scope)
     OR EXISTS (SELECT 1 FROM ai_conversation) THEN
    RAISE EXCEPTION '旧聊天尚未清空，取消选库结构变更';
  END IF;
END $$;

ALTER TABLE conversation_scope
  DROP CONSTRAINT IF EXISTS "conversation_scope_knowledgeMode_check",
  DROP COLUMN "knowledgeMode";
ALTER TABLE conversation_knowledge_base
  DROP CONSTRAINT conversation_knowledge_base_pkey,
  ADD PRIMARY KEY ("conversationId");
