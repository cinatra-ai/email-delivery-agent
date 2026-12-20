# Email Delivery Agent

The final send step of an outreach campaign. Connect your mailbox in workspace settings and install this agent from the marketplace, then invoke it (directly, or from the Email Outreach Agent, which embeds the preparing steps and keeps the send at its top level) with an approved draft bundle, a confirmed recipient list, a campaign ID and, optionally, the sender address. After you decide on the publish card, a model step hands each approved email once to the email connector's `email_send` by its ids; the host fills address, subject and text from the card. The agent then reports, from the host's record, how many emails were handed to the mail connector and how many were not sent. Handed over is not delivered. A decline ends the run before anything is sent.

## Works with

- The Email Connector (`@cinatra-ai/email-connector`), a version whose `email_send` fills each bound value from the Recipients line that carries the email's artifact id, and that offers `email_sender_addresses_list`
- A Cinatra host that holds `email_send` calls for a released publish decision item by item and serves `run_decision_items_used`; on an older host the calls or the report are refused and the run fails

## Capabilities

- Send an approved outreach campaign after you decide on the application's publish card, which shows the sending mailbox, the recipients with each subject, the emails and the call to action
- Ask for the sender only when the calling agent hands in none: it reads the addresses you may send from through the email connector and offers them as a choice; a handed-in sender must be one email address, or the run ends with a plain sentence before anything is filed
- Send through one model step that is given only the two ids of each approved email; it never sees a body
- End with plain sentences on how many emails were handed to the mail connector and how many were not sent
- Hand the calling orchestrator each approved email with whether it was handed over
