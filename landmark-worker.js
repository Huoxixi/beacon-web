import { locateLandmark } from "./landmark.js?v=pinned1";

self.onmessage = ({data}) => {
  self.postMessage(locateLandmark(data.frame, data.template, data.rotation));
};
