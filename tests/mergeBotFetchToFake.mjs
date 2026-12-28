// Loaded with node --import by the merge-bot process tests only: every call
// that would go to api.github.com goes to the fake GitHub named in
// MERGE_BOT_TEST_GITHUB instead, in this process and in the Kraken check it starts.
const target = process.env.MERGE_BOT_TEST_GITHUB;
if (target) {
  const real = globalThis.fetch;
  globalThis.fetch = (url, opts) => real(String(url).replace('https://api.github.com', target), opts);
}
