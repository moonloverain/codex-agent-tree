// Windows IApplicationActivationManager. The caller supplies a validated Store
// application ID. No arbitrary command line or alternate profile is accepted.
using System;
using System.Runtime.InteropServices;

public static class AgentTreeActivation {
    [ComImport, Guid("2E941141-7F97-4756-BA1D-9DECDE894A3D"),
     InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IActivation {
        [PreserveSig]
        int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id,
            [MarshalAs(UnmanagedType.LPWStr)] string args, uint flags, out uint pid);
    }

    public static int Open(string app, int port) {
        if (port < 1024 || port > 65535 ||
            !app.StartsWith("OpenAI.Codex_2p2nqsd0c76g0!", StringComparison.Ordinal))
            throw new ArgumentException("Unexpected launch parameters.");
        var clsid = new Guid("45BA127D-10A8-46EA-8AB7-56EA9078943C");
        object service = Activator.CreateInstance(Type.GetTypeFromCLSID(clsid));
        try {
            uint process;
            string options = "--remote-debugging-address=127.0.0.1 --remote-debugging-port=" + port;
            int hr = ((IActivation)service).ActivateApplication(app, options, 0, out process);
            Marshal.ThrowExceptionForHR(hr);
            if (process == 0) throw new InvalidOperationException("Codex did not start.");
            return checked((int)process);
        } finally {
            Marshal.FinalReleaseComObject(service);
        }
    }
}
