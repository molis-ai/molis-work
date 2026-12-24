import { arraySchema, objectSchema, serviceAction, type ServiceCall } from "@molis-ai/molis-work-plugin-sdk";
import type { ServiceActions } from "../../service-actions.js";
import { str } from "../action-helpers.js";

// Either configured Connect scope (read_only or read_write) permits reads. Restricted keys are checked by Stripe.
const account = { service_id: "stripe", methods: ["oauth", "token"] } as const;
const nullable = { type: ["string", "null"] } as const;
const amount = { type: "integer" } as const;
const money = { id: str, currency: str };
const filter = objectSchema({ customer: str, cursor: nullable }, []);

async function list(path: string, params: URLSearchParams, call: ServiceCall, fields: Record<string, unknown>) {
  const after = call.cursor.read();
  if (after) params.set("starting_after", after);
  const { data } = await call.request(path + (params.size ? "?" + params : ""), {
    response: objectSchema({ data: arraySchema(objectSchema({ id: str })), has_more: { type: "boolean" } }),
  });
  const last = data.data.at(-1);
  if (data.has_more && !last) return call.refuse("upstream");
  // In particular, a PaymentIntent's client_secret must never enter action results.
  const items = data.data.map((row: Record<string, unknown>) => Object.fromEntries(Object.keys(fields).map(key => [key, row[key]])));
  return { items, next_cursor: data.has_more ? call.cursor.next(last!.id) : null };
}

const customer = objectSchema({ id: str, name: nullable, email: nullable });
const customers = serviceAction("stripe.customer.list", {
  title: "List customers", description: "Look up Stripe customers, optionally by exact email address.",
  title_text: { key: "stripe.customer.list" }, description_text: { key: "stripe.customer.list.description" },
  account, effect: "read", result_items: { list: "items", id: "id", title: "name" }, input: objectSchema({ email: str, cursor: nullable }, []),
  output: objectSchema({ items: arraySchema(customer), next_cursor: nullable }),
}, ({ email }, call) => list("/v1/customers", new URLSearchParams(email ? { email } : {}), call, customer.properties));

const invoice = objectSchema({ ...money, number: nullable, customer: nullable, status: nullable, amount_due: amount, amount_paid: amount });
const invoices = serviceAction("stripe.invoice.list", {
  title: "List invoices", description: "Check Stripe invoices and amounts due, optionally by customer ID.",
  title_text: { key: "stripe.invoice.list" }, description_text: { key: "stripe.invoice.list.description" },
  account, effect: "read", result_items: { list: "items", id: "id", title: "number" }, input: filter, output: objectSchema({ items: arraySchema(invoice), next_cursor: nullable }),
}, ({ customer }, call) => list("/v1/invoices", new URLSearchParams(customer ? { customer } : {}), call, invoice.properties));

const payment = objectSchema({ ...money, customer: nullable, status: str, amount: amount, amount_received: amount });
const payments = serviceAction("stripe.payment.list", {
  title: "List payments", description: "Check Stripe payment status and amounts received, optionally by customer ID.",
  title_text: { key: "stripe.payment.list" }, description_text: { key: "stripe.payment.list.description" },
  account, effect: "read", result_items: { list: "items", id: "id" }, input: filter, output: objectSchema({ items: arraySchema(payment), next_cursor: nullable }),
}, ({ customer }, call) => list("/v1/payment_intents", new URLSearchParams(customer ? { customer } : {}), call, payment.properties));

export default { actions: [customers, invoices, payments] } satisfies ServiceActions;
