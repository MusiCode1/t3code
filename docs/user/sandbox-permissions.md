# Sandbox permissions

In an environment configured for OpenShell, each thread has its own sandbox. The agent and the thread terminal run in that sandbox, with the project available at its usual path.

When a task needs extra access, the agent can ask for it in the thread. Check the destination and reason for each item, then approve the selected items or decline the request. The agent receives a result for each item and can continue with the access that was granted.

The agent can ask for specific HTTP methods and paths, use of a credential at an HTTP endpoint, SSH to a destination, a secret file, or access to another folder. Some folder changes take effect when the sandbox starts for a later turn. The thread shows which grants are waiting and which are active.

Use the thread's sandbox permissions section to revoke a grant. For access that was delivered as a file, revocation removes the delivery file. Avoid posting a delivered secret in the conversation or saving it in the project.
