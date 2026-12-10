// Prints the release tag (v<package.json version>). With CI_COMMIT_TAG set (a tag pipeline),
// fails unless the tag matches package.json.
import { run, tag } from './cli.mjs';

run(async () => {
  const ciTag = process.env.CI_COMMIT_TAG;
  if (ciTag && ciTag !== tag) throw new Error(`tag ${ciTag} does not match package.json (${tag})`);
  console.log(tag);
});
