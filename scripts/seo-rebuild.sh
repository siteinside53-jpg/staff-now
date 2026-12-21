#!/bin/bash
# Retired: GitHub Actions rebuilds the public site every six hours.
# Never publish a local worktree, including when invoked by legacy cron.
echo "Local StaffNow deployment disabled. Use GitHub Actions > Deploy Web on main." >&2
exit 0
