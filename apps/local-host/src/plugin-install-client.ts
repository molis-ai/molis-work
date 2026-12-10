import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { actionErrorFromResponse } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_GATEWAY_PATH, actionGatewayHomeId } from "./action-gateway.js";
import { resolveConfiguredHome } from "./product-home.js";
import { cliAccountUncertain, connectResidentAccount } from "./resident-account-connection.js";
import { RESIDENT_HOST_URL_ENV, postToResidentHost, residentHostAddress, residentHostOrigin } from "./resident-host-request.js";
import { cliText } from "@molis-ai/molis-work-app-cli";

export interface LocalPluginInstallInput {
  /** The package, read from its file or made from a source directory by the command. */
  bundle: unknown;
  project_id: string;
  home?: string;
}

/**
 * Installing a package is asked of this Home's resident Host and of no one else: it is the process that runs the Home's plugins and the
 * only one that may write their installations. When nothing answers, or the answer is lost, the command stops; it never installs in its
 * own process; a lost answer is checked by running it again (the same package already installed is not installed twice).
 */
export async function runLocalPluginInstall(input: LocalPluginInstallInput): Promise<Record<string, unknown>> {
  const home = input.home ?? resolveConfiguredHome();
  const address = residentHostAddress(home);
  const connection = await connectResidentAccount(home, address, cliAccountUncertain);
  const homeId = actionGatewayHomeId(connection.homeDirectory);
  const answer = await postToResidentHost({ origin: residentHostOrigin(address), homeDirectory: connection.homeDirectory,
    controlToken: connection.controlToken, homeId, path: ACTION_GATEWAY_PATH,
    uncertain: stage => cliText(stage === "interrupted" ? "workbench.cli.plugin-install-interrupted" : "workbench.cli.plugin-install-incomplete"),
    body: { operation: "plugin.install", home_id: homeId, project_id: input.project_id, bundle: input.bundle } });
  if (!answer) throw new ActionError("actions.service_unavailable", `这个 Home 的常驻服务没有响应（${address}）；安装只交给它来做。先打开 Molis Work；它不在这个地址时用环境变量 ${RESIDENT_HOST_URL_ENV} 指定`);
  if (!answer.ok) throw actionErrorFromResponse(answer.status, answer.body);
  return answer.body;
}
