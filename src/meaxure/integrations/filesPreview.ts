import { sketch } from "../../sketch";
import { exportSpecification, savePath as exportSavePath } from "../export";
import { context } from "../common/context";
import { openURL } from "../helpers/helper";

const SETTINGS_BASE_URL_KEY = "co.jebbs.sketch-meaxure.filesPreview.baseUrl";
const SETTINGS_PROJECT_NAME_KEY = "co.jebbs.sketch-meaxure.filesPreview.projectName";
const SETTINGS_USERNAME_KEY = "co.jebbs.sketch-meaxure.filesPreview.username";

function normalizeBaseUrl(url: string): string {
  let s = (url || "").trim();
  if (!s) return "";
  // Keep it simple: don't try to auto-add scheme; user should input a full base URL.
  return s.replace(/\/+$/, "");
}

function safeJsonParse(text: string) {
  try {
    return JSON.parse(text);
  } catch (e) {
    return undefined;
  }
}

function runTask(launchPath: string, args: string[], options?: { cwd?: string }) {
  const task = NSTask.alloc().init();
  task.setLaunchPath(launchPath);
  task.setArguments(args);
  if (options && options.cwd) {
    task.setCurrentDirectoryPath(options.cwd);
  }

  const pipe = NSPipe.pipe();
  task.setStandardOutput(pipe);
  task.setStandardError(pipe);

  task.launch();
  task.waitUntilExit();

  const data = pipe.fileHandleForReading().readDataToEndOfFile();
  const output = NSString.alloc().initWithData_encoding(data, NSUTF8StringEncoding).toString();
  const status = task.terminationStatus();
  return { status, output };
}

function fileExists(p: string): boolean {
  if (!p) return false;
  return NSFileManager.defaultManager().fileExistsAtPath(p);
}

function fileMTimeMs(p: string): number {
  try {
    const attrs = NSFileManager.defaultManager().attributesOfItemAtPath_error(p, null);
    const date = attrs && attrs.objectForKey(NSFileModificationDate);
    if (!date) return 0;
    return date.timeIntervalSince1970() * 1000;
  } catch (e) {
    return 0;
  }
}

function setClipboard(text: string) {
  const pb = NSPasteboard.generalPasteboard();
  pb.clearContents();
  pb.setString_forType(text, NSPasteboardTypeString);
}

async function curlJson(args: string[]) {
  const { status, output } = runTask("/usr/bin/curl", args);
  if (status !== 0) {
    const err: any = new Error("CURL_FAILED");
    err.details = output;
    throw err;
  }
  const json = safeJsonParse(output);
  if (!json) {
    const err: any = new Error("INVALID_JSON_RESPONSE");
    err.details = output;
    throw err;
  }
  return json;
}

async function fpLogin(baseUrl: string, username: string, password: string): Promise<string> {
  const url = `${baseUrl}/api/auth/login`;
  const payload = JSON.stringify({ username, password });
  const json = await curlJson([
    "-sS",
    "-X", "POST",
    url,
    "-H", "Content-Type: application/json",
    "-d", payload
  ]);
  if (!json.token) {
    const err: any = new Error("LOGIN_FAILED");
    err.details = JSON.stringify(json);
    throw err;
  }
  return json.token;
}

async function fpListProjects(baseUrl: string, token: string) {
  const url = `${baseUrl}/api/projects?includePublic=true`;
  return curlJson([
    "-sS",
    url,
    "-H", `Authorization: Bearer ${token}`
  ]);
}

async function fpCreateProject(baseUrl: string, token: string, payload: any) {
  const url = `${baseUrl}/api/projects`;
  return curlJson([
    "-sS",
    "-X", "POST",
    url,
    "-H", `Authorization: Bearer ${token}`,
    "-H", "Content-Type: application/json",
    "-d", JSON.stringify(payload)
  ]);
}

async function fpUploadVersion(baseUrl: string, token: string, projectId: string, zipPath: string, payload: any) {
  const url = `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/versions`;
  const args = [
    "-sS",
    "-X", "POST",
    url,
    "-H", `Authorization: Bearer ${token}`,
    "-F", `bundle=@${zipPath};type=application/zip`,
    "-F", `versionLabel=${payload.versionLabel}`,
    "-F", `makeCurrent=${payload.makeCurrent ? "true" : "false"}`
  ];
  if (payload.notes) {
    args.push("-F", `notes=${payload.notes}`);
  }
  return curlJson(args);
}

async function fpShareLink(baseUrl: string, token: string, projectId: string) {
  const url = `${baseUrl}/api/projects/${encodeURIComponent(projectId)}/share-link`;
  return curlJson([
    "-sS",
    url,
    "-H", `Authorization: Bearer ${token}`
  ]);
}

function zipDirectoryContents(dirPath: string, zipPath: string) {
  // Zip contents (not the parent folder) so extracted root contains index.html.
  const { status, output } = runTask("/usr/bin/zip", ["-qry", zipPath, "."], { cwd: dirPath });
  if (status !== 0) {
    const err: any = new Error("ZIP_FAILED");
    err.details = output;
    throw err;
  }
}

export async function exportAndUploadFilesPreview() {
  const storedBaseUrl = sketch.Settings.settingForKey(SETTINGS_BASE_URL_KEY) as any;
  const storedProjectName = sketch.Settings.settingForKey(SETTINGS_PROJECT_NAME_KEY) as any;
  const storedUsername = sketch.Settings.settingForKey(SETTINGS_USERNAME_KEY) as any;

  const baseUrl = normalizeBaseUrl(sketch.UI.prompt(
    "Files Preview",
    "Server base URL (e.g. https://preview.example.com or http://localhost:4000)",
    storedBaseUrl || ""
  ));
  if (!baseUrl) return;
  sketch.Settings.setSettingForKey(SETTINGS_BASE_URL_KEY, baseUrl);

  const defaultProject = storedProjectName || (context && context.document ? context.document.fileName : "") || "MeaXure";
  const projectName = (sketch.UI.prompt("Files Preview", "Project name (exact match)", defaultProject) || "").trim();
  if (!projectName) return;
  sketch.Settings.setSettingForKey(SETTINGS_PROJECT_NAME_KEY, projectName);

  const defaultUsername = storedUsername || "";
  const username = (sketch.UI.prompt("Files Preview", "Username", defaultUsername) || "").trim();
  if (!username) return;
  sketch.Settings.setSettingForKey(SETTINGS_USERNAME_KEY, username);

  const tokenHint = sketch.UI.prompt("Files Preview", "Token (optional, paste JWT to skip password login)", "");
  const tokenFromUser = (tokenHint || "").trim();
  const password = tokenFromUser
    ? ""
    : (sketch.UI.promptSecure("Files Preview", "Password (not stored)", "") || "");
  if (!tokenFromUser && !password) return;

  const now = new Date();
  const defaultVersion = now.toISOString().slice(0, 10);
  const versionLabel = (sketch.UI.prompt("Files Preview", "Version label", defaultVersion) || "").trim();
  if (!versionLabel) return;
  const notes = (sketch.UI.prompt("Files Preview", "Notes (optional)", "") || "").trim();

  sketch.UI.message("MeaXure: exporting...");

  // Avoid accidentally uploading a previous export if the user cancels.
  const startTs = Date.now();
  await exportSpecification();

  const saveDir = exportSavePath;
  if (!saveDir) return;

  const indexPath = `${saveDir}/index.html`;
  if (!fileExists(indexPath)) {
    sketch.UI.message("Upload requires index.html. Please enable Export option (advanced mode) when exporting.");
    return;
  }
  const mtime = fileMTimeMs(indexPath);
  if (mtime && mtime + 2000 < startTs) {
    // Likely a stale export path from a previous run.
    sketch.UI.message("Export seems cancelled or unchanged; aborting upload.");
    return;
  }

  const zipPath = `${NSTemporaryDirectory()}meaxure-${Date.now()}.zip`;
  zipDirectoryContents(saveDir, zipPath);

  sketch.UI.message("Files Preview: logging in...");
  const token = tokenFromUser || await fpLogin(baseUrl, username, password);

  sketch.UI.message("Files Preview: resolving project...");
  const listResp = await fpListProjects(baseUrl, token);
  const projects = (listResp && listResp.projects) ? listResp.projects : [];
  const matches = projects.filter((p) => (p.name || "").trim() === projectName);
  let projectId: string = null;
  if (matches.length === 1) {
    projectId = matches[0].id;
  } else if (matches.length > 1) {
    sketch.UI.message(`Multiple projects named "${projectName}". Please rename or use a unique name.`);
    return;
  } else {
    const shouldCreate = sketch.UI.confirm(
      "Files Preview",
      `Project "${projectName}" not found. Create it now?`,
      "Create",
      "Cancel"
    );
    if (!shouldCreate) return;
    const makePublic = sketch.UI.confirm(
      "Files Preview",
      "Make this project public (anyone with the link can access)?",
      "Public",
      "Private"
    );
    const createResp = await fpCreateProject(baseUrl, token, {
      name: projectName,
      description: "",
      visibility: makePublic ? "public" : "private",
      allowCollaboration: false
    });
    projectId = createResp && createResp.project ? createResp.project.id : null;
    if (!projectId) {
      sketch.UI.message("Failed to create project.");
      return;
    }
  }

  sketch.UI.message("Files Preview: uploading ZIP...");
  const uploadResp = await fpUploadVersion(baseUrl, token, projectId, zipPath, {
    versionLabel,
    notes,
    makeCurrent: true
  });
  const version = uploadResp && uploadResp.version ? uploadResp.version : null;
  const versionId = version ? version.id : null;
  if (!versionId) {
    sketch.UI.message("Upload failed (no version id returned).");
    return;
  }

  const privateUrl = `${baseUrl}/preview/projects/${projectId}/${versionId}/index.html`;
  let finalUrl = privateUrl;
  try {
    const share = await fpShareLink(baseUrl, token, projectId);
    if (share && share.url) {
      finalUrl = share.url;
    }
  } catch (e) {
    // Project may be private; ignore.
  }

  setClipboard(finalUrl);
  sketch.UI.message("Uploaded! Link copied to clipboard.");

  const shouldOpen = sketch.UI.confirm("Files Preview", "Open preview link now?", "Open", "Later");
  if (shouldOpen) {
    openURL(finalUrl);
  }
}

