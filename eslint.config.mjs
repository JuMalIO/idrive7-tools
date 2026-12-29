// ESLint: code rules (typescript-eslint's strictest type-checked sets, plus braces and blank lines around if);
// the layout is Prettier's (.prettierrc), so eslint-config-prettier turns off the rules that would fight it.
// The same rules as the other repos' eslint.config.mjs (each repo keeps its own copy: the projects and files differ).
import tseslint from 'typescript-eslint';
import stylistic from '@stylistic/eslint-plugin';
import prettier from 'eslint-config-prettier';
import esX from 'eslint-plugin-es-x';

export default tseslint.config(
  {
    // generated, built, or BMW's
    ignores: ['**/dist/', '**/node_modules/', 'eslint.config.mjs', 'test/'],
  },
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        // every project but the solution file (tsconfig.json); the tools see shared/ through their rootDirs
        project: ['./build-tools/tsconfig.json', './tools/*/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // the tools' code runs on the head unit's Node 8.16: no ES2018+ built-ins (Array.prototype.flatMap,
    // Object.fromEntries, Promise.prototype.finally, ...), which TypeScript doesn't compile down. ES2018+ syntax
    // TypeScript does compile down for the ES2017 target is fine.
    files: ['tools/*/src/**/*.ts'],
    ...esX.configs['flat/restrict-to-es2017'],
    rules: {
      ...esX.configs['flat/restrict-to-es2017'].rules,
      'es-x/no-optional-catch-binding': 'off',
      'es-x/no-optional-chaining': 'off',
      'es-x/no-nullish-coalescing-operators': 'off',
      'es-x/no-logical-assignment-operators': 'off',
      'es-x/no-numeric-separators': 'off',
      'es-x/no-rest-spread-properties': 'off',
      'es-x/no-async-iteration': 'off',
      'es-x/no-class-instance-fields': 'off',
      'es-x/no-class-static-fields': 'off',
    },
  },
  prettier,
  {
    plugins: { '@stylistic': stylistic },
    rules: {
      // every if, else, for, while with braces
      curly: ['error', 'all'],
      // numbers in texts ('row ' + 3, `${id}`) are fine; unknown, any or objects are not
      '@typescript-eslint/restrict-plus-operands': [
        'error',
        { allowNumberAndString: true },
      ],
      '@typescript-eslint/restrict-template-expressions': [
        'error',
        { allowNumber: true },
      ],
      // '' is "no value" for the car's texts: `text || '--'` means it; ?? would keep ''
      '@typescript-eslint/prefer-nullish-coalescing': [
        'error',
        { ignorePrimitives: { string: true, boolean: true } },
      ],
      // a blank line before and after every if
      '@stylistic/padding-line-between-statements': [
        'error',
        { blankLine: 'always', prev: '*', next: 'if' },
        { blankLine: 'always', prev: 'if', next: '*' },
      ],
    },
  }
);
