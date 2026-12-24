// Both the reporting service and the installed application use this tracker.
export const issueRepository = 'timkay/nicotine';

export function githubIssue({description, diagnostics}) {
  const text = description.trim();
  const firstLine = text.split(/[\r\n]/, 1)[0];
  return {
    title: Array.from(firstLine).slice(0, 120).join(''),
    body: text + '\n\nSystem information\n\n' + diagnostics.split('\n').map(line => '    ' + line).join('\n'),
  };
}

export function reportedIssueNumber(url) {
  const prefix = 'https://github.com/' + issueRepository + '/issues/';
  if (typeof url !== 'string' || !url.startsWith(prefix)) return '';
  const number = url.slice(prefix.length);
  return /^\d+$/.test(number) ? number : '';
}
