# Blanket Run

A live dispatch board for a winter clothing drive.
Built for **Winter Hacks 2026**, event three of the Bharat Builds Tour.

**Live app:** https://yqys3ypby22wrqpglfh3po7jom0giznd.lambda-url.ap-south-1.on.aws/
**Demo video:** _YouTube link to be added_

---

## The problem

Every winter, donation drives in Indian cities collect blankets, quilts and jackets
faster than anyone can move them. The stock sits in boxes at a collection point while
a night shelter a few kilometres away is still short.

The groups doing this work coordinate on WhatsApp. Two volunteers read the same
message, both drive to the same collection point, and one of them wasted an evening.
Another bundle gets forgotten entirely. Worst of all, nobody records what actually
reached the shelter, so the group has no idea what is still outstanding.

## What Blanket Run does

One shared board for the whole drive, which anyone can open on a phone.

- Every bundle is listed with what is inside it and which shelter asked for it.
- A map shows each collection point and a line to its destination shelter. The line
  changes as the run moves.
- A volunteer types their name and takes a run. It locks to them immediately.
- Taking a run issues a **four character handover code**.
- At the shelter, someone types that code in. Only then does the run close.
- Any run that has been out for more than ninety minutes is flagged for a chase.
- One click prints a clean sheet with a signature column, to pin at the collection point.

## The hard part, and how it is solved

### 1. Two volunteers, one bundle

The board must never tell two people the same bundle is theirs. Reading the row,
checking it is free, then writing it would fail: both requests can read "waiting"
in the same instant and both then write.

The claim is one conditional write in Amazon DynamoDB:

```js
UpdateExpression:    "SET #s = :out, volunteer = :who, takenAt = :now, code = :code",
ConditionExpression: "#s = :waiting"
```

DynamoDB evaluates the condition and performs the write as a single atomic operation.
If two claims arrive together, exactly one succeeds. The loser comes back as
`ConditionalCheckFailedException`, which the app turns into a plain message naming
who beat them.

### 2. A board that says delivered should mean delivered

Most volunteer boards stop at "claimed", which is the moment they stop being true.
Blanket Run closes the loop with the handover code, checked by the same mechanism:

```js
ConditionExpression: "#s = :out AND code = :code"
```

A delivery cannot be recorded by anyone who was not standing at the shelter with the
volunteer's phone. Giving a run back uses `#s = :out AND volunteer = :who`, so a
volunteer can only release their own.

The codes use an alphabet with no O, 0, I, 1 or L, because they get read aloud in
the dark and written on slips of paper.

## Where AWS fits

| Service | What it does here |
|---|---|
| **AWS Lambda** | Runs the whole application. One Node.js function serves the web page and handles `/api/runs`, `/api/take`, `/api/deliver` and `/api/putback`. |
| **Lambda Function URL** | Gives the app its public HTTPS address, with no API Gateway or load balancer. |
| **Amazon DynamoDB** | Stores the runs. Its conditional writes are what make both guarantees above possible. |
| **AWS IAM** | The execution role that lets the function reach the table. |

Region `ap-south-1` (Mumbai). Usage sits inside the always-free allowances of
1 million Lambda requests and 25 GB of DynamoDB storage per month.

```
Browser ──HTTPS──> Lambda Function URL ──> Lambda (index.mjs) ──> DynamoDB
                                              │                   blanket-bundles
                                              └── serves the HTML page too
```

No build step, no framework, no client dependencies. One file.

## Design

The interface deliberately avoids the look of a generated dashboard. The palette is
drawn from Indian winter donation drives: warm paper, a madder red, a moss green,
set against a dark field. Headings are a high contrast serif, the interface is a
plain civic sans, and run codes are monospaced. Claimed and delivered runs carry a
rubber-stamp mark rather than a coloured pill.

## Running it yourself

1. Create a DynamoDB table `blanket-bundles` with partition key `id` (String).
2. Create a Node.js Lambda function and upload this folder as a .zip.
3. Give its execution role read and write access to that table.
4. Turn on a Function URL with auth type NONE.
5. Open the URL. The table fills itself with sample runs on first visit.

Set `TABLE_NAME` as an environment variable if you name the table differently.

The demo deployment attaches `AmazonDynamoDBFullAccess` for speed. A production
deployment should scope the policy to this one table.

## Data

The runs are sample data for a fictional Bengaluru drive. The localities and the
approximate coordinates are real places; the collection points, shelters and
volunteers are invented.

## AI tools used

Claude (Anthropic) was used to help write and review the code, and to drive the AWS
console setup.

## Licence

MIT
