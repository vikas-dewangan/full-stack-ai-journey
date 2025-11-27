import { useState } from "react";
import axios from "axios";

function App() {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const userId = "vikas"; // TEMP — later add login

  const sendMessage = async () => {
    if (!input.trim()) return;

    const userMsg = { sender: "user", text: input };
    setMessages((prev) => [...prev, userMsg]);

    const res = await axios.post("http://localhost:5000/api/chat", {
      message: input,
      userId,
    });

    const botMsg = { sender: "bot", text: res.data.reply };
    setMessages((prev) => [...prev, botMsg]);
    setInput("");
  };

  return (
    <div style={{ padding: 20 }}>
      <h1>AI Chat App</h1>

      <div
        style={{
          border: "1px solid #ccc",
          padding: 10,
          height: 300,
          overflowY: "auto",
          marginBottom: 10,
        }}
      >
        {messages.map((m, i) => (
          <p key={i} style={{ color: m.sender === "user" ? "blue" : "green" }}>
            <b>{m.sender}:</b> {m.text}
          </p>
        ))}
      </div>

      <div>
        <input
          id="messageInput"
          style={{
            padding: 10,
            width: `-webkit-fill-available`,
            background: "#f8f8f800",
            border: "1px solid rgb(204, 204, 204)",
            color: "white",
          }}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && sendMessage()}
          placeholder="Type your message..."
        />
      </div>

      <div
        style={{
          display: "flex",
          gap: "10px",
          marginTop: "10px",
          justifyContent: "flex-end",
        }}
      >
        <button
          style={{ padding: 10 }}
          onClick={async () => {
            await axios.post("http://localhost:5000/api/reset", { userId });
            setMessages([]);
          }}
        >
          Reset Conversation
        </button>
        <button style={{ padding: 10 }} onClick={sendMessage}>
          Send
        </button>
      </div>
    </div>
  );
}

export default App;
