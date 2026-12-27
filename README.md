# Email Delivery Agent

Send reviewed campaign emails directly or through Email Outreach. Install from the Cinatra marketplace and connect your mailbox in workspace settings.

## Works with

- Install `@cinatra-ai/email-artifacts` and `@cinatra-ai/email-connector`. The connector must offer `email_sender_addresses_list` and bind `email_send` values by artifact ID on the Recipients line.
- Cinatra must enforce publish approval per email and answer in `run_decision_items_used` how each call ended. On an older host the run stops after the test email.

## Capabilities

- Supply `confirmedRecipientsRef`, `approvedDraftBundleRef`, `callToAction` and approved body revisions in `emailBodies`. `campaignId` names the campaign the send belongs to. Each list and bundle is limited to 50 entries. A draft without its approved body, or a body that no approved draft names, stops the run.
- Choose a connected sender if none was supplied. An invalid sender stops the run before filing. Use single ASCII addresses. Write international domains in `xn--` form.
- Type one test address. A missing or invalid address or a match with a listed recipient after trimming spaces and ignoring case stops the run. Another spelling, a forwarding or a group address that reaches a recipient is not recognised, so that person would get the test.
- Approve the test on its own card. Only the first approved email goes to the test address, with `[Test] ` before the subject. The development recipient override redirects the test to the override address.
- The send card opens only after the test call ended without an error. If not, the run stops and says whether the test failed, was not tried or has no known result. Check the test inbox. If the test is missing or wrong, choose **Do not allow**. Check the test address, sender, recipients, subjects and all emails on the card. Declining either card ends the run without sending to the list.
- After approval, the sending model gets only two IDs per email. The host supplies the address, subject and body. The report counts emails as sent, failed, not tried or result not known, and names each failed address with its reason. Sent means the connector took the email without an error, not that it was delivered. The caller gets each email's result, and the recipient records keep the status.
