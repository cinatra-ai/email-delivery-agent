# Email Delivery Agent

The final send step of an outreach campaign. Connect your Gmail account in workspace settings and install this agent from the marketplace, then invoke it (directly, or from the Email Outreach Agent, which embeds the preparing steps and keeps the send, the publishing step, at its top level) with an approved draft bundle, a confirmed recipient list, a campaign ID and, optionally, the sender email address; without one, the agent reads the addresses you may send from through the email connector and asks you to pick one. After you decide on the publish card, a model step hands each approved email once to the email connector's `email_send` by its ids; the host fills address, subject and text from the card. The agent then reports, from the host's record, how many emails were handed to the mail connector and how many were not sent. Handed over is not delivered. A decline ends the run before anything is sent.

## Works with

- The Email Connector (`@cinatra-ai/email-connector`), a version whose `email_send` fills each bound value from the Recipients line that carries the email's artifact id
- A Cinatra host that fills and holds `email_send` calls for a released publish decision item by item and serves `run_decision_items_used` on its passthrough road; on an older host the calls or the report are refused and the run fails

## Capabilities

- Send an approved outreach campaign through your connected email provider, after you decide on the send on the application's publish card, which shows the sending mailbox, the recipients with the subject of each email, the emails and the call to action; the card shows the real addressees, not the dev-mode override recipient that gets the mail
- Ask for the sender only when the calling agent hands in none: it reads the addresses you may send from through the email connector's `email_sender_addresses_list` and offers them as a choice; a sender that is handed in must be one email address, or the run ends with a plain sentence before anything is filed; the campaign ID, the approved draft bundle reference, the confirmed recipients reference and the values the publish card shows (the recipients, the email bodies and the call to action) are handed in by the orchestrating agent
- Send through one model step that is given only the two ids of each approved email and calls `email_send` once for each; it never sees a body
- End with plain sentences on how many emails were handed to the mail connector and how many were not sent, counted from the host's record
- Hand the calling orchestrator each approved email with whether it was handed over, and whether the approved send was used as a whole
