import { defineConfig } from '@neon/config/v1'

export default defineConfig({
  buckets: {
    uploads: { access: 'private' }, // 对话附件
    rag: { access: 'private' } // 知识库原件
  }
})
