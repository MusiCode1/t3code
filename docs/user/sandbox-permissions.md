# Sandbox permissions

In an environment configured for OpenShell, each thread has its own sandbox. The agent and the thread terminal run in that sandbox, with the project available at its usual path.

When a task needs extra access, the agent can ask for it in the thread. Check the destination and reason for each item, then approve the selected items or decline the request. The agent receives a result for each item and can continue with the access that was granted.

The agent can ask for specific HTTP methods and paths, use of a credential at an HTTP endpoint, SSH to a destination, a secret file, or access to another folder. Some folder changes take effect when the sandbox starts for a later turn. The thread shows which grants are waiting and which are active.

Use the thread's sandbox permissions section to revoke a grant. For access that was delivered as a file, revocation removes the delivery file. Avoid posting a delivered secret in the conversation or saving it in the project.

## Browser access and mobile alerts

If the environment is configured for Cloudflare Access, open its URL in your browser and sign in through Access. You can review permission requests from that browser session.

For background permission alerts, sign in to the same T3 Connect account on your phone and host. On a host you already reach directly, `t3 connect link --publish-only` enables activity publishing after the service restarts. To open the thread from an alert, the mobile app also needs a working connection to the environment. See [Mobile notifications](mobile-notifications.md).
