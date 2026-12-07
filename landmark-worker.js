import { locateLandmark } from "./landmark.js?v=scene2";

self.onmessage = ({data}) => {
  self.postMessage(locateLandmark(data.frame, data.template, data.rotation));
};
