import { register } from "../../lib/oauth.js";
export const onRequestPost = ({ request, data: { env } }) => register(request, env);
