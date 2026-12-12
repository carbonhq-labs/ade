declare module "react" {
  interface FormHTMLAttributes<T> {
    toolname?: string;
    tooldescription?: string;
  }

  interface InputHTMLAttributes<T> {
    toolparamdescription?: string;
  }
}

export function respondToWebMcpSubmit(event: Event, result: Promise<unknown>) {
  if (
    "agentInvoked" in event && event.agentInvoked === true &&
    "respondWith" in event && typeof event.respondWith === "function"
  ) {
    event.respondWith(result);
  }
}
