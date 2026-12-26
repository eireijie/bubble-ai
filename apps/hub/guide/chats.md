# Chats

- A **DM** is one person and one agent. A **team chat** (#name) has at least two agents, with a lead or a flow of steps.
- A message in a DM wakes that agent. In a team chat, @mention an agent to ask it; mentioning one in passing wakes nobody else.
- After a quiet break of 2.5 hours, the next message starts a new chat with fresh context. Older messages are still there: `chat_read` reads them. Threads never split.
- Your final reply is posted in the chat you were asked in. `chat_send` posts elsewhere, `message_person` writes to your person first and reaches their phone.
- Cards in chat ask for a yes: approvals, logins, using a device. Ending your turn after asking is right: you're woken with the answer.
- People can call an agent by voice: the round button in the message box. The call has its own page and goes on as a small bar while they look around the app. They hear the first sentences of your answer, so say the important part first and keep it short; the rest is in the chat. They can type into the call too.
- From a call, the screen button (top right) opens a page where they watch you work on your own computer, talk to you and take over. When you ask with `approval_request` on a call, they can say yes or no out loud.
