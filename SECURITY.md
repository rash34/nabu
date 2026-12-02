# Security policy

Nabu reads private e-mail and chat messages and can act on them, so we take security reports seriously.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private vulnerability reporting instead:
**Security → Report a vulnerability** on this repository.

Include steps to reproduce, the impact you see, and the version or commit. We aim to reply within a few days.

## Especially in scope

- Prompt injection through e-mails, chats or web pages that leads to an action the user did not approve
- Sending, pushing or publishing that bypasses the autonomy level or approval
- Weaknesses in the remote (phone) access: key handling, blocked methods, tunnel exposure
- Secrets leaking into the database, logs or model prompts

## Supported versions

Nabu is in alpha; only the latest `main` is supported.
