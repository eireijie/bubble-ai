import { describe, expect, it } from "vitest";
import { announces, opening } from "../src/voice/opening.ts";

describe("the first words of an answer", () => {
  it("fit what was asked to be looked at", () => {
    for (const [said, about] of [
      ["What's on my calendar tomorrow?", /calendar/],
      ["Hey Harry, am I free on Friday afternoon? Check my schedule.", /calendar/],
      ["Do I have any meetings today?", /calendar/],
      ["Did Sam email me back?", /email/],
      ["Any new emails?", /email/],
      ["Can you check my messages?", /messages/],
      ["What are my reminders for today?", /list/],
      ["Look at my notes about the trip and tell me the dates.", /notes/],
      ["What's the weather like tomorrow?", /look(?:ing)? that up/i],
      ["Can you find flights to Boston?", /look(?:ing)? that up/i],
      ["Can you look in your folder and tell me what the file called menu says?", /look/],
      ["Is there a PDF in my downloads?", /look/],
    ] as const) expect([said, opening(said)]).toEqual([said, expect.stringMatching(about)]);
  });
  it("only take on what is to be done, whatever it's about", () => {
    for (const said of ["Can you book a table for two on Friday?", "Add a meeting with Sam to my calendar.", "Send an email to Dana saying I'm late.", "Nice. Could you please move it to three?", "Harry, create a plan for the launch.", "Remind me to call mum tonight."])
      expect([said, opening(said)]).toEqual([said, expect.stringMatching(/moment/)]);
  });
  it("aren't there for what the agent simply answers", () => {
    for (const said of ["Hey Harry, how's it going?", "What's a good quick dinner with mushrooms?", "And what would go with that for dessert?", "Which of those is faster to make?", "Nice. Would kids like that?", "Tell me a joke.", "Can you explain how a heat pump works?", "What do you think of the idea?", "I love my calendar.", "Yeah, that sounds good.", "What's the capital of France?", "Who wrote Dune?", "Remind me why we do this.", "I sent the email.", "Thanks!", ""])
      expect([said, opening(said)]).toEqual([said, null]);
  });
  it("never claim that something is done, and stay out of other languages", () => {
    for (const said of ["Send an email to Dana.", "Delete the file.", "Check my calendar.", "Any new messages?"]) expect(opening(said)).not.toMatch(/\b(?:done|sent|added|booked|deleted|found|you have|there (?:is|are))\b/i);
    expect(opening("Check my calendar.", "fr-FR")).toBeNull();
    expect(opening("Check my calendar.", "en-GB")).not.toBeNull();
  });
  it("know the agent saying the same from an answer", () => {
    for (const s of ["I'll check the working folder for menu.txt and read it.", "Let me look.", "One moment.", "Sure, I'll pull that up."]) expect([s, announces(s)]).toEqual([s, true]);
    for (const s of ["It says mushroom risotto.", "You're free after three.", "I couldn't find it.", "There are two meetings."]) expect([s, announces(s)]).toEqual([s, false]);
  });
});
