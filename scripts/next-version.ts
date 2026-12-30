import { execFileSync } from 'node:child_process'

/** A "feat" since the last release raises the middle number. Anything else raises the last. */
export function nextVersion(last: string | undefined, subjects: string[]) {
  if (!last) return '0.1.0'
  const [major, minor, patch] = last.replace(/^v/, '').split('.').map(Number)
  return subjects.some(s => /^feat(\(.+\))?!?: /.test(s)) ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`
}

if (import.meta.main) {
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
  const [last] = git('tag', '--list', 'v*.*.*', '--sort=-v:refname')
  console.log(nextVersion(last, git('log', '--format=%s', last ? `${last}..HEAD` : 'HEAD')))
}
