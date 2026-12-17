import { route } from '../server/router.js';

export default {
  async fetch(request) {
    return route(request);
  },
};
