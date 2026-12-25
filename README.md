# Email Delivery Agent

The final send step of an outreach campaign. Connect your mailbox in workspace settings and install this agent from the marketplace, then invoke it (directly, or from the Email Outreach Agent, which embeds the preparing steps and keeps the send at its top level) with an approved draft bundle, a confirmed recipient list, a campaign ID and, optionally, the sender address. Before the send, one test email goes out: you type one address, allow the test on its own publish card, and the first approved email is sent there with "[Test] " before its subject. You then say whether it arrived and is right. Only that answer opens the send card, which lists every email; the other emails are not test-sent, so read them there. After you decide on the send card, a model step hands each approved email once to the email connector's `email_send` by its ids; the host fills address, subject and text from the card. The agent then reports, from the host's record, how many emails were handed to the mail connector and how many were not sent. Handed over is not delivered. A decline on either card, a test address that is not one email address or that equals a recipient's address as listed, a test email that was not handed over, or the answer that it is not right ends the run before the send card. Nothing is sent to the list before the send card, and the test goes only to the address you typed and released on its card. The typed address is compared with each recipient's address as listed, after trim and in lower case. Another spelling, a forwarding or a group address that reaches a recipient is not recognised, so that person would get the test.

## Works with

- The Email Connector (`@cinatra-ai/email-connector`), a version whose `email_send` fills each bound value from the Recipients line that carries the email's artifact id, and that offers `email_sender_addresses_list`
- A Cinatra host that holds `email_send` calls for a released publish decision item by item and serves `run_decision_items_used`; on an older host the calls or the report are refused and the run fails

## Capabilities

- Send a test of the first approved email to one address you type, which must not equal a recipient's address as listed, and open the send card only after you say that the test arrived and is right (the run knows that the test was handed to the mail connector; that it arrived is your own confirmation)
- Send an approved outreach campaign after you decide on the application's publish card, which shows the sending mailbox, the recipients with each subject, the emails and the call to action
- Ask for the sender only when the calling agent hands in none: it reads the addresses you may send from through the email connector and offers them as a choice; a handed-in sender must be one email address, or the run ends with a plain sentence before anything is filed
- Take an address in ASCII letters, digits and signs only: write an international domain in its `xn--` form, for example `me@xn--mller-kva.example`; a mailbox with other letters is not taken
- Send through one model step that is given only the two ids of each approved email; it never sees a body
- End with plain sentences on how many emails were handed to the mail connector and how many were not sent
- Hand the calling orchestrator each approved email with whether it was handed over
