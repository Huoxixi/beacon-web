import { createTracker } from "./landmark.js?v=align1";

let track;

self.onmessage = ({data}) => {
  if (data.template) {
    track = createTracker(data.template);
    return;
  }
  const {frame, rotation, time} = data;
  self.postMessage(track(frame,rotation,time));
};
