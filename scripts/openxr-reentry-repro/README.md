# SteamVR Vulkan device switch reproducer

A 218-line C++ OpenXR app reproducing SteamVR's fatal assertion when a second
VR session uses a different Vulkan device. It needs the OpenXR loader and Vulkan;
it has no Chromium, WebGL, video, window-system, or application swapchain code.

## Build and run on Steam Frame

```sh
bash build.sh
./build/openxr-reentry
```

The build uses the installed C++17 compiler and Vulkan development files, fetches
official OpenXR 1.1.65 headers, and links SteamVR's bundled OpenXR loader at
`/opt/steamvr/bin/linuxarm64/libopenxr_loader.so`. It writes only to `build/`.
For another Linux installation, set `OPENXR_LOADER` to its loader library path.

Each run briefly opens blank VR sessions. On the affected runtime the default
case aborts on the first `xrBeginFrame` of session two:

```text
cycle=2 frame=1 xrBeginFrame
ASSERT: "pVulkanDevice->m_pDevice == m_pExportDevice" at
/data/src/common/vrcommon/vrrenderer/sharedresource_linux.cpp:1693.
```

Control case, keeping the same Vulkan device:

```sh
./build/openxr-reentry --reuse-device
# PASS: both session cycles completed
```

To capture SteamVR's assertion and a stack trace:

```sh
gdb -q -batch -ex run -ex 'bt 14' --args ./build/openxr-reentry
```

SteamVR printed its detailed assertion while attached to GDB in these tests.
A normal invocation reported an abort without the assertion text on stdout.

## Sequence

1. Create one `XrInstance` with `XR_KHR_vulkan_enable2` and obtain the HMD system.
2. Create a Vulkan 1.1 instance and device A through the OpenXR Vulkan helpers.
3. Create session A, wait for `READY`, begin it, and complete four empty frames.
4. Request exit, wait for `STOPPING`, end the session, and destroy it.
5. Create device B using the same Vulkan instance and physical device. Device A
   stays alive, so B has a distinct handle and no old graphics handle is freed.
6. Create session B, wait for `READY`, begin it, and call `xrWaitFrame` followed
   by `xrBeginFrame`. SteamVR aborts inside the latter call.

`--reuse-device` changes only step 5: session B receives device A. Both sessions
then complete, and the app destroys the OpenXR instance before its Vulkan objects.

Empty frames are intentional: the OpenXR specification defines
[`xrEndFrame` with zero layers](https://registry.khronos.org/OpenXR/specs/1.1/man/html/xrEndFrame.html).
Devices are created using
[`xrCreateVulkanDeviceKHR`](https://registry.khronos.org/OpenXR/specs/1.1/man/html/xrCreateVulkanDeviceKHR.html)
and passed through
[`XrGraphicsBindingVulkan2KHR`](https://registry.khronos.org/OpenXR/specs/1.1/man/html/XrGraphicsBindingVulkan2KHR.html).

## Measured results — December 3, 2026

- Valve Steam Frame, arm64.
- SteamOS 0.5.11, build `20261125.6132624`.
- SteamVR/OpenXR 2.19.5; bundled loader and normal Valve `fdm_injection` layer.
- OpenXR headers 1.1.65, Vulkan API 1.1, GCC 15.2.1.

| Case | Result |
| --- | --- |
| Switch Vulkan device, five independent processes | 5/5 aborted with `SIGABRT` at session two's first frame |
| Reuse Vulkan device, five independent processes | 5/5 completed both sessions |
| Switch device with all Chromium processes closed | Same abort |
| Reuse device with all Chromium processes closed | Both sessions completed |

The GDB trace confirms the exact assertion previously observed through Chromium:
`xrBeginFrame` enters `/opt/steamvr/bin/linuxarm64/vrclient.so`, which calls `abort`.
This isolates the trigger to changing the session's Vulkan device while retaining
the OpenXR instance. Stale runtime device-associated state is a hypothesis;
SteamVR's internal implementation has not been inspected.

Evidence:

- [Five paired trials](evidence/results.json)
- [Trials with Chromium closed](evidence/without-chromium.json)
- [Assertion and backtrace](evidence/backtrace.txt)
- [Failing run](evidence/switch-device-1.log)
- [Passing control](evidence/reuse-device-1.log)

These are automated lifecycle and crash measurements, not a visual headset test.
