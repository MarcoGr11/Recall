// Conventional Commits + заборона атрибуції ШІ в повідомленнях комітів (CLAUDE.md §1).
// "Claude API" і пакети @anthropic-ai/... дозволені: це назви залежностей проєкту.
const FORBIDDEN = [
  /co-authored-by:/i,
  /generated with/i,
  /claude code/i,
  /noreply@anthropic\.com/i,
];

export default {
  extends: ['@commitlint/config-conventional'],
  plugins: [
    {
      rules: {
        'no-ai-attribution': ({ raw }) => {
          const hit = FORBIDDEN.find((re) => re.test(raw ?? ''));
          return [!hit, `commit message must not contain ${hit}`];
        },
      },
    },
  ],
  rules: { 'no-ai-attribution': [2, 'always'] },
};
