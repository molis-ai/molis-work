import { WebSocket } from 'ws';

// ws creates server-side sockets with null address and a third options argument.
export function roomSocket(onSend: (data: string) => void = () => {}) {
  const socket: WebSocket = Reflect.construct(WebSocket, [null, [], {autoPong:true}]);
  let readyState: number = WebSocket.OPEN;
  Object.defineProperty(socket, 'readyState', {get: () => readyState});
  socket.pause = socket.resume = () => {};
  socket.terminate = () => {
    if (readyState === WebSocket.CLOSED) return;
    readyState = WebSocket.CLOSED;
    socket.emit('close');
  };
  socket.send = (data, callback) => {
    onSend(String(data));
    if (typeof callback === 'function') callback();
  };
  return socket;
}
