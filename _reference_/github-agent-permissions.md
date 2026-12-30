For your ce-ade Agent machine, I recommend a **GitHub fine-grained personal access token**.

[Create a fine-grained token](https://github.com/settings/personal-access-tokens/new)

### Repository access

Select **Only select repositories** and choose the repositories the Agent will work on.

### Repository permissions

| Permission | Access |
|---|---|
| **Contents** | Read and write |
| **Metadata** | Read-only (automatic) |
| Workflows | Read and write, only if editing GitHub Actions workflows |
| Pull requests | No access |
| Actions | No access |
| Administration | No access |
| Everything else | No access |

I checked ce-ade's implementation. The Agent uses Git to clone, fetch, commit and push task branches. It currently doesn't require GitHub's pull request API.

If you only want the Agent to clone and pull repositories without publishing changes, **Contents → Read-only** is sufficient.

### On the Agent machine

- Store authentication using Git Credential Manager.
- Keep the token on the Agent machine.
- Never embed it in the repository URL or send it through Connect.

You can also sign in directly using Git Credential Manager without manually creating a token.

**My recommendation:** Contents read and write, Metadata read-only, and everything else disabled.

[GitHub token permissions](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens) · [Git Credential Manager](https://docs.github.com/en/get-started/git-basics/caching-your-github-credentials-in-git)