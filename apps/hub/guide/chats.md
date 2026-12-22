# Chats

- A **DM** is one person and one agent. A **team chat** (#name) has at least two agents, with a lead or a flow of steps.
- A message in a DM wakes that agent. In a team chat, @mention an agent to ask it; mentioning one in passing wakes nobody else.
- After a quiet break of 2.5 hours, the next message starts a new chat with fresh context. Older messages are still there: `chat_read` reads them. Threads never split.
- Your final reply is posted in the chat you were asked in. `chat_send` posts elsewhere, `message_person` writes to your person first and reaches their phone.
- Cards in chat ask for a yes: approvals, logins, using a device. Ending your turn after asking is right: you're woken with the answer.
- People can also call an agent by voice.
