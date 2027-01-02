import { chatAndDocs } from "../feishu-lark.js";

export default chatAndDocs("lark", "docx:document", {
  chats: {
    title: "List Lark group chats", description: "List groups the Lark bot belongs to with im:chat:readonly.",
    title_text: { key: "lark.chat.list" }, description_text: { key: "lark.chat.list.help" },
  },
  history: {
    title: "Read Lark group messages", description: "Read messages visible to the Lark bot with im:message.history:readonly.",
    title_text: { key: "lark.chat.messages" }, description_text: { key: "lark.chat.messages.help" },
  },
  inChat: {
    title: "Lark · Read a group as text", description: "Read the latest messages of one Lark group: who wrote each, when and what. Its subject id is <account>:<chat_id>, with the connection id of the Lark account. The app that the account was connected through has to be in the group. Replies inside a topic are not heard of. With the credentials of an app, messages that apps wrote do not count, and those of the person themself do: to wait for what a bot posts, use an account the person signed in to.",
    title_text: { key: "lark.chat.context" }, description_text: { key: "lark.chat.context.help" },
  },
  toThePerson: {
    title: "Lark · Read a message as text", description: "Read one Lark message that was written to the person, directly or by mentioning them or everybody: who wrote it, when and what. Wait for this kind without an id for anything that is written to the person. Its subject id is <account>:<message_id>, with the connection id of a Lark account the person signed in to themself.",
    title_text: { key: "lark.message.context" }, description_text: { key: "lark.message.context.help" },
  },
  read: {
    title: "Read a Lark document", description: "Read the plain text of a shared Lark document with docx:document:readonly.",
    title_text: { key: "lark.document.read" }, description_text: { key: "lark.document.read.help" },
  },
  send: {
    title: "Send a Lark message", description: "Send text to a Lark group chat. Set content to a JSON string with a text field.",
    title_text: { key: "lark.message.send" }, description_text: { key: "lark.message.send.help" },
  },
  reply: {
    title: "Reply to a Lark message", description: "Reply to a Lark message. Set content to a JSON string with a text field.",
    title_text: { key: "lark.message.reply" }, description_text: { key: "lark.message.reply.help" },
  },
  create: {
    title: "Create a Lark document", description: "Create a blank Lark document with a title and an optional folder.",
    title_text: { key: "lark.document.create" }, description_text: { key: "lark.document.create.help" },
  },
});
