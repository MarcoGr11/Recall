import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default [
  { ignores: ['**/node_modules/**', '**/coverage/**', 'src/frontend/**', 'docs/**'] },
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: globals.node },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', ignoreRestSiblings: true }],
      // SRS-NFR-SEC-12, §2.4: лише параметризовані запити Kysely
      'no-restricted-syntax': [
        'error',
        {
          selector: "MemberExpression[object.name='sql'][property.name='raw']",
          message: 'sql.raw заборонено (SRS-NFR-SEC-12): використовуйте параметризовані запити.',
        },
      ],
    },
  },
  prettier,
];
