// Reads public GitHub data into profile/data/github.json. Needs GITHUB_TOKEN.
import { mkdir, readFile, writeFile } from 'node:fs/promises';

const here = (p) => new URL(p, import.meta.url);
const token = process.env.GITHUB_TOKEN;
if (!token) {
  console.log('No GITHUB_TOKEN set: skipping the fetch. Cards will use sample data.');
  process.exit(0);
}
const { username } = JSON.parse(await readFile(here('./config.json'), 'utf8'));

async function gql(query, variables) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json().catch(() => ({}));
  // Fail loudly: a broken fetch must never replace real cards with sample ones.
  if (!res.ok || json.errors || !json.data?.user) {
    throw new Error(`GitHub API ${res.status}: ${JSON.stringify(json.errors ?? json.message ?? 'no user')}`);
  }
  return json.data.user;
}

const user = await gql(`query($login:String!){ user(login:$login){
  followers{ totalCount } pullRequests{ totalCount } issues{ totalCount }
  contributionsCollection{ contributionYears contributionCalendar{ totalContributions
    weeks{ contributionDays{ date contributionCount contributionLevel } } } } } }`, { login: username });

// Only public, non-fork repos the user owns.
const repos = [];
for (let after = null; ;) {
  const { repositories: r } = await gql(`query($login:String!,$after:String){ user(login:$login){
    repositories(first:100, after:$after, ownerAffiliations:OWNER, isFork:false, privacy:PUBLIC){
      pageInfo{ hasNextPage endCursor }
      nodes{ stargazerCount languages(first:20, orderBy:{field:SIZE,direction:DESC}){ edges{ size node{ name } } } } } } }`,
  { login: username, after });
  repos.push(...r.nodes);
  if (!r.pageInfo.hasNextPage) break;
  after = r.pageInfo.endCursor;
}

// contributionsCollection covers at most a year, so add the years up.
const years = user.contributionsCollection.contributionYears;
let commits = 0;
if (years.length) {
  const perYear = await gql(`query($login:String!){ user(login:$login){ ${years.map((y) =>
    `y${y}: contributionsCollection(from:"${y}-01-01T00:00:00Z", to:"${y}-12-31T23:59:59Z"){ totalCommitContributions }`).join(' ')} } }`,
  { login: username });
  commits = Object.values(perYear).reduce((sum, y) => sum + y.totalCommitContributions, 0);
}

const languages = {};
for (const r of repos) for (const e of r.languages.edges) languages[e.node.name] = (languages[e.node.name] ?? 0) + e.size;

const level = { NONE: 0, FIRST_QUARTILE: 1, SECOND_QUARTILE: 2, THIRD_QUARTILE: 3, FOURTH_QUARTILE: 4 };
const calendar = user.contributionsCollection.contributionCalendar;
const data = {
  commits,
  prs: user.pullRequests.totalCount,
  issues: user.issues.totalCount,
  stars: repos.reduce((sum, r) => sum + r.stargazerCount, 0),
  repos: repos.length,
  followers: user.followers.totalCount,
  contributions: calendar.totalContributions,
  languages,
  days: calendar.weeks.flatMap((w) => w.contributionDays.map((d) => ({ date: d.date, count: d.contributionCount, level: level[d.contributionLevel] }))),
};
await mkdir(here('./data/'), { recursive: true });
await writeFile(here('./data/github.json'), JSON.stringify(data, null, 1));
console.log(`Saved GitHub data for ${username}: ${data.contributions} contributions, ${data.repos} repos.`);
