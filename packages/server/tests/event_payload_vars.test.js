import { request as request } from "../auth/testhelp.js";
import getApp from "../app.js";
import {
  getAdminLoginCookie,
  toInclude,
  toNotInclude,
  resetToFixtures,
} from "../auth/testhelp.js";
import db from "@saltcorn/data/db";
import { getState } from "@saltcorn/data/db/state";
import Trigger from "@saltcorn/data/models/trigger";
import WorkflowStep from "@saltcorn/data/models/workflow_step";
import WorkflowRun from "@saltcorn/data/models/workflow_run";
import { sleep } from "@saltcorn/data/tests/mocks";

// a plugin whose webhook route emits an event for each incoming message
const registerWhatsAppPlugin = () =>
  getState().registerPlugin("mock_whatsapp", {
    sc_plugin_api_version: 1,
    eventTypes: {
      WhatsAppMessage: {
        hasChannel: true,
        payload: {
          from: { type: "String", description: "Sender phone number" },
          to: { type: "String", description: "Receiving business number" },
          sent_at: { type: "Date" },
          // already declared in scope, so only typed on row
          user: { type: "String" },
          // not an identifier, so only typed on row
          "message-id": { type: "String" },
          // a reserved word, so only typed on row
          default: { type: "Bool" },
        },
      },
    },
  });

const getAppWithPlugin = async () => {
  const app = await getApp({ disableCsrf: true });
  registerWhatsAppPlugin();
  return app;
};

let trigger;
let step;

beforeAll(async () => {
  await resetToFixtures();
  registerWhatsAppPlugin();
  trigger = await Trigger.create({
    name: "wa_inbound",
    action: "Workflow",
    when_trigger: "WhatsAppMessage",
    channel: "inbox",
    configuration: {},
  });
  await WorkflowStep.create({
    trigger_id: trigger.id,
    name: "mark_seen",
    action_name: "SetContext",
    initial_step: true,
    configuration: { ctx_values: "{seen: true}" },
  });
  step = await WorkflowStep.findOne({
    trigger_id: trigger.id,
    name: "mark_seen",
  });
});
afterAll(async () => {
  await sleep(200);
  db.close();
});

jest.setTimeout(30000);

describe("Event payload variables in the code editor", () => {
  it("types row and declares each variable for a workflow on the event", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getAppWithPlugin();
    await request(app)
      // as the workflow editor's code field requests it
      .get(
        "/admin/ts-declares?user=maybe&workflow=yes&event_type=WhatsAppMessage&nojoins=yes"
      )
      .set("Cookie", loginCookie)
      .expect(toInclude("declare const row: Row & {"))
      .expect(toInclude(`"from": string;`))
      .expect(toInclude(`"sent_at": Date;`))
      .expect(toInclude(`"message-id": string;`))
      .expect(toInclude("declare const from: string;"))
      .expect(toInclude("declare const to: string;"))
      .expect(toInclude("declare const sent_at: Date;"))
      .expect(toNotInclude("declare const user: string;"))
      .expect(toInclude(`"default": boolean;`))
      .expect(toNotInclude("declare const message-id"))
      .expect(toNotInclude("declare const default"));
  });
  it("keeps the plain row declaration otherwise", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getAppWithPlugin();
    for (const url of [
      "/admin/ts-declares?workflow=yes",
      "/admin/ts-declares?workflow=yes&event_type=Insert",
      "/admin/ts-declares?workflow=yes&event_type=__proto__",
    ])
      await request(app)
        .get(url)
        .set("Cookie", loginCookie)
        .expect(toInclude("declare const row: Row;"))
        .expect(toNotInclude("declare const from: string;"));
    // only workflows get the event's context
    await request(app)
      .get("/admin/ts-declares?event_type=WhatsAppMessage")
      .set("Cookie", loginCookie)
      .expect(toNotInclude("declare const from: string;"));
  });
});

describe("Event payload variables in the step form", () => {
  it("lists the variables and passes the event to the code editor", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getAppWithPlugin();
    await request(app)
      .get(`/actions/stepedit/${trigger.id}/${step.id}`)
      .set("Cookie", loginCookie)
      .expect(toInclude("Variables from the WhatsAppMessage event"))
      .expect(toInclude("<code>from</code> (String): Sender phone number"))
      .expect(toInclude("<code>message-id</code> (String)"))
      .expect(toInclude(`eventType="WhatsAppMessage"`))
      .expect(toInclude("<code>sent_at</code>"));
  });
  it("shows nothing for a workflow on an event without a payload", async () => {
    const plain = await Trigger.create({
      name: "plain_wf",
      action: "Workflow",
      when_trigger: "Never",
      configuration: {},
    });
    const loginCookie = await getAdminLoginCookie();
    const app = await getAppWithPlugin();
    await request(app)
      .get(`/actions/stepedit/${plain.id}`)
      .set("Cookie", loginCookie)
      .expect(toInclude("Step settings"))
      .expect(toNotInclude("Variables from the"))
      .expect(toNotInclude(`eventType=`));
  });
});

describe("Event payload variables on the run page", () => {
  it("shows the values a run received from the event", async () => {
    const loginCookie = await getAdminLoginCookie();
    const app = await getAppWithPlugin();
    Trigger.emitEvent(
      "WhatsAppMessage",
      "inbox",
      {},
      {
        from: "+15550001",
        to: "+15550002",
        "message-id": "wamid.1",
      }
    );
    let run;
    for (let i = 0; i < 100 && !run; i++) {
      await sleep(100);
      run = (await WorkflowRun.find({ trigger_id: trigger.id }))[0];
    }
    expect(run).toBeTruthy();
    expect(run.context.from).toBe("+15550001");
    await request(app)
      .get(`/actions/run/${run.id}`)
      .set("Cookie", loginCookie)
      .expect(toInclude("Variables from the WhatsAppMessage event"))
      .expect(toInclude("<code>+15550001</code>"))
      .expect(toInclude("<code>+15550002</code>"))
      .expect(toInclude("<code>wamid.1</code>"))
      .expect(toInclude("Receiving business number"))
      .expect(toInclude("not set"));
  });
});
