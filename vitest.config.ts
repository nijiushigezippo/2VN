import { defineConfig } from 'vitest/config';
import { resolve } from 'path';

export default defineConfig({
  test: {
    environment: 'node',
    globals: false,
    include: ['tests/**/*.test.ts'],
    // Temporary startup diagnostics are never part of the product suite.
    // The three named files were archived to .task/startup-diagnosis/diagnostics;
    // this keeps any remaining tmp-*.test.ts diagnostic out of discovery without
    // deleting or moving it.
    exclude: ['tests/tmp-*.test.ts'],
    testTimeout: 10000
  },
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared')
    }
  }
});
