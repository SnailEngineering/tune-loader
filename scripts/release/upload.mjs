// Usage: node scripts/release/upload.mjs <file>...
// Adds installers to the draft GitHub release for package.json's version, creating the draft
// at the current commit if needed. Refuses if that version is already published, or if the draft
// was started from a different commit (all installers must come from the same code).
import { client, headCommit, pkg, run, tag } from './cli.mjs';

run(async () => {
  const files = process.argv.slice(2).filter((f) => !f.endsWith('.blockmap'));
  if (files.length === 0) throw new Error('no files to upload');
  const gh = client();
  const head = headCommit();
  const release = await gh.ensureDraft(tag, { target: head, name: `Tune Loader ${pkg.version}` });
  if (release.target_commitish !== head && process.env.RELEASE_ALLOW_OTHER_COMMIT !== '1') {
    throw new Error(
      `draft ${tag} was started from ${release.target_commitish.slice(0, 12)}, but this build is ` +
        `${head.slice(0, 12)}. Build from that commit, or delete the draft and start again.`,
    );
  }
  for (const file of files) await gh.upload(release, file);
  console.log(`✓ ${files.length} file(s) on draft ${tag}: ${release.html_url}`);
});
