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
