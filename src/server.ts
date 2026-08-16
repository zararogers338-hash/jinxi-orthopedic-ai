import { config } from "./config.ts"
import { createJinxiServer, runtimeState } from "./http/server.ts"

const server = await createJinxiServer()
console.log(`[jinxi] ${config.version} http://${server.hostname}:${server.port}`)
console.log(`[jinxi] OIR ${config.databasePath}`)
const modelSettings = runtimeState.modelSettings.publicView()
console.log(`[jinxi] model=${modelSettings.model} key=${modelSettings.api_key_configured ? "configured" : "missing"}`)

export default server
