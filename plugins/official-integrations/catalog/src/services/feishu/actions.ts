import { chatAndDocs } from "../feishu-lark.js";

export default chatAndDocs("feishu", "docx:document:create", {
  chats: {
    title: "List Feishu group chats", description: "List groups the Feishu bot belongs to with im:chat:readonly.",
    title_text: { key: "feishu.chat.list" }, description_text: { key: "feishu.chat.list.help" },
  },
  history: {
    title: "Read Feishu group messages", description: "Read messages visible to the Feishu bot with im:message.history:readonly.",
    title_text: { key: "feishu.chat.messages" }, description_text: { key: "feishu.chat.messages.help" },
  },
  inChat: {
    title: "Feishu · Read a group as text", description: "Read the latest messages of one Feishu group: who wrote each, when and what. Its subject id is <account>:<chat_id>, with the connection id of the Feishu account. The app that the account was connected through has to be in the group. Replies inside a topic are not heard of. With the credentials of an app, messages that apps wrote do not count, and those of the person themself do: to wait for what a bot posts, use an account the person signed in to.",
    title_text: { key: "feishu.chat.context" }, description_text: { key: "feishu.chat.context.help" },
  },
  toThePerson: {
    title: "Feishu · Read a message as text", description: "Read one Feishu message that was written to the person, directly or by mentioning them or everybody: who wrote it, when and what. Wait for this kind without an id for anything that is written to the person. Its subject id is <account>:<message_id>, with the connection id of a Feishu account the person signed in to themself.",
    title_text: { key: "feishu.message.context" }, description_text: { key: "feishu.message.context.help" },
  },
  read: {
    title: "Read a Feishu document", description: "Read the plain text of a shared Feishu document with docx:document:readonly.",
    title_text: { key: "feishu.document.read" }, description_text: { key: "feishu.document.read.help" },
  },
  send: {
    title: "Send a Feishu message", description: "Send text to a Feishu group chat. Set content to a JSON string with a text field.",
    title_text: { key: "feishu.message.send" }, description_text: { key: "feishu.message.send.help" },
  },
  reply: {
    title: "Reply to a Feishu message", description: "Reply to a Feishu message. Set content to a JSON string with a text field.",
    title_text: { key: "feishu.message.reply" }, description_text: { key: "feishu.message.reply.help" },
  },
  create: {
    title: "Create a Feishu document", description: "Create a blank Feishu document with a title and an optional folder.",
    title_text: { key: "feishu.document.create" }, description_text: { key: "feishu.document.create.help" },
  },
});
