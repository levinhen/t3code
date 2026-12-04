// agy 1.5.23 rewrites a running command's whole task log about once a second while output
// keeps arriving, so total writes grow with the square of a noisy command's run time.
export const ANTIGRAVITY_LONG_RUNNING_COMMAND_INSTRUCTIONS = `<long_running_commands>
While a command runs, your command tool rewrites its whole task log about once a second whenever new output arrives. A command that runs for minutes or hours and keeps printing (a dev server, a watch mode, \`tail -f\`, a long verbose build) therefore writes gigabytes to disk. Start such a command with its output redirected to a file, for example \`pnpm dev > /tmp/myapp-dev.log 2>&1\`, and read that file with \`tail\` or \`grep\` when you need it. Commands that finish within seconds need no redirect, even when their output is large.
</long_running_commands>`;
