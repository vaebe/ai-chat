CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS knowledge_base (
  id text PRIMARY KEY, "userId" text NOT NULL,
  name text NOT NULL, description text NOT NULL DEFAULT '',
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "deletedAt" timestamptz, UNIQUE ("userId", id)
);
CREATE INDEX IF NOT EXISTS knowledge_base_owner ON knowledge_base ("userId","updatedAt") WHERE "deletedAt" IS NULL;

CREATE TABLE IF NOT EXISTS knowledge_document (
  id text PRIMARY KEY, "userId" text NOT NULL, "baseId" text NOT NULL,
  name text NOT NULL, "activeVersionId" text, "pendingVersionId" text,
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "deletedAt" timestamptz, UNIQUE ("userId", id),
  CHECK ("activeVersionId" IS NULL OR "activeVersionId" <> "pendingVersionId"),
  FOREIGN KEY ("userId","baseId") REFERENCES knowledge_base ("userId",id)
);
CREATE INDEX IF NOT EXISTS knowledge_document_owner ON knowledge_document ("userId","baseId") WHERE "deletedAt" IS NULL;

CREATE TABLE IF NOT EXISTS document_version (
  id text PRIMARY KEY, "userId" text NOT NULL, "documentId" text NOT NULL,
  version integer NOT NULL CHECK (version >= 1), name text NOT NULL,
  "requestId" text NOT NULL, "objectKey" text NOT NULL UNIQUE,
  digest text NOT NULL, size integer NOT NULL, "indexProfile" text NOT NULL,
  status text NOT NULL CHECK (status IN ('uploading','pending','indexing','ready','failed','superseded')),
  uploaded boolean NOT NULL DEFAULT false,
  "totalChunks" integer NOT NULL DEFAULT 0, "completedChunks" integer NOT NULL DEFAULT 0,
  preparation text NOT NULL CHECK (preparation IN ('worker','worker-cloud')),
  "uploadUntil" timestamptz, "tempCleanedAt" timestamptz,
  "leaseId" text, "leaseUntil" timestamptz, "errorCode" text,
  CONSTRAINT document_version_plugin_limits CHECK (
    "totalChunks" BETWEEN 0 AND 12000 AND size BETWEEN 1 AND
      CASE WHEN lower(name) ~ '\.(txt|md)$' THEN 8000003
           WHEN lower(name) ~ '\.docx$' THEN 10485760
           ELSE 209715200 END
  ),
  CONSTRAINT document_version_has_plan CHECK (NOT uploaded OR "totalChunks" > 0),
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "purgeAt" timestamptz, "deletedAt" timestamptz, "cleanedAt" timestamptz,
  "cleanupAfter" timestamptz,
  CHECK (("leaseId" IS NULL) = ("leaseUntil" IS NULL)),
  CHECK ("completedChunks" BETWEEN 0 AND "totalChunks"),
  CHECK (status <> 'ready' OR (uploaded AND "totalChunks" > 0 AND "completedChunks" = "totalChunks")),
  UNIQUE ("documentId", version), UNIQUE ("userId","requestId"), UNIQUE ("userId",id),
  FOREIGN KEY ("userId","documentId") REFERENCES knowledge_document ("userId",id)
);
-- 指定页识别保存原页数与有序页码。旧版沿用 preparation 区分整份云端和本地。
ALTER TABLE document_version ADD COLUMN IF NOT EXISTS "pdfSelection" jsonb;
-- 导入时固定来源和密钥摘要。历史云端版本只使用过站点 Key。
ALTER TABLE document_version ADD COLUMN IF NOT EXISTS "cloudSource" text CHECK ("cloudSource" IN ('site','personal'));
ALTER TABLE document_version ADD COLUMN IF NOT EXISTS "cloudKeyHash" text;
CREATE INDEX IF NOT EXISTS document_version_lease ON document_version ("userId","leaseUntil") WHERE "leaseId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS document_version_purge ON document_version ("purgeAt") WHERE "cleanedAt" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS document_one_active ON document_version ("documentId")
  WHERE "deletedAt" IS NULL AND status='ready';
CREATE UNIQUE INDEX IF NOT EXISTS document_one_pending ON document_version ("documentId")
  WHERE "deletedAt" IS NULL AND status IN ('uploading','pending','indexing','failed');

-- 未变更的内容也登记新请求号，避免该请求号日后被用于别的文档。
CREATE TABLE IF NOT EXISTS document_import (
  "userId" text NOT NULL, "requestId" text NOT NULL, fingerprint text NOT NULL, "versionId" text NOT NULL,
  PRIMARY KEY ("userId","requestId"),
  FOREIGN KEY ("userId","versionId") REFERENCES document_version ("userId",id)
);

CREATE TABLE IF NOT EXISTS document_chunk (
  id text PRIMARY KEY, "versionId" text NOT NULL REFERENCES document_version (id),
  ordinal integer NOT NULL CHECK (ordinal >= 0), "headingPath" text NOT NULL,
  "startOffset" integer NOT NULL, "endOffset" integer NOT NULL,
  text text NOT NULL, prefix text NOT NULL, "indexProfile" text NOT NULL, embedding vector(768),
  page integer, paragraph integer, "tableHeader" text, keywords tsvector NOT NULL,
  CHECK ("startOffset" >= 0 AND "startOffset" < "endOffset"), UNIQUE ("versionId",ordinal)
);

CREATE INDEX IF NOT EXISTS document_chunk_keywords ON document_chunk USING gin (keywords);

-- PDF 和云端解析文档按页保存正文。
CREATE TABLE IF NOT EXISTS document_pdf (
  "versionId" text PRIMARY KEY REFERENCES document_version (id),
  "pageCount" integer NOT NULL CHECK ("pageCount" BETWEEN 1 AND 2000),
  "jobId" text, "submittedAt" timestamptz,
  body text, "pageStarts" integer[]
);
-- 识别结果按子文档页序暂存。核对分片后只保留合并的完整预览。
ALTER TABLE document_pdf ADD COLUMN IF NOT EXISTS recognized text[];
ALTER TABLE document_pdf ADD COLUMN IF NOT EXISTS credits double precision;
