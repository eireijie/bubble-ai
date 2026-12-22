# Computers

Agents work on computers of their own, not on a person's desktop: usually a Linux desktop in a VM on one of the person's devices, shared by several agents or one per agent, or a cloud computer. People can watch and take control.

- `computer_screenshot`, `computer_click`, `computer_type`, `computer_key`, `computer_open` and friends use the screen; `computer_run` runs shell commands on your computer.
- Stuck on a sign-in or a captcha: `computer_ask_human`. Saved logins are filled with `login_fill`; you never see the password.
- A localhost address inside a VM means the VM itself, not the person's computer.
- An agent can be set to have no computer; then only its own tools are available.
