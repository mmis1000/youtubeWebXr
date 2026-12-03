#define XR_USE_GRAPHICS_API_VULKAN
#include <vulkan/vulkan.h>
#include <openxr/openxr.h>
#include <openxr/openxr_platform.h>

#include <chrono>
#include <cstdio>
#include <cstring>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

static XrInstance xr = XR_NULL_HANDLE;
static XrSystemId system_id = XR_NULL_SYSTEM_ID;
static XrEnvironmentBlendMode blend_mode = XR_ENVIRONMENT_BLEND_MODE_OPAQUE;

static void check_xr(XrResult result, const char* call) {
  if (XR_FAILED(result)) {
    char name[XR_MAX_RESULT_STRING_SIZE] = {};
    if (xr) xrResultToString(xr, result, name);
    throw std::runtime_error(std::string(call) + ": " + name + " (" + std::to_string(result) + ")");
  }
}
static void check_vk(VkResult result, const char* call) {
  if (result != VK_SUCCESS)
    throw std::runtime_error(std::string(call) + ": " + std::to_string(result));
}
#define XR(call) check_xr((call), #call)
#define VK(call) check_vk((call), #call)

template<class T> static T load(const char* name) {
  PFN_xrVoidFunction fn = nullptr;
  XR(xrGetInstanceProcAddr(xr, name, &fn));
  if (!fn) throw std::runtime_error(name);
  return reinterpret_cast<T>(fn);
}

static void create_instance() {
  const char* extension = XR_KHR_VULKAN_ENABLE2_EXTENSION_NAME;
  XrInstanceCreateInfo info{XR_TYPE_INSTANCE_CREATE_INFO};
  std::strcpy(info.applicationInfo.applicationName, "OpenXR reentry repro");
  info.applicationInfo.apiVersion = XR_MAKE_VERSION(1, 0, 0);
  info.enabledExtensionCount = 1;
  info.enabledExtensionNames = &extension;
  XR(xrCreateInstance(&info, &xr));
  XrInstanceProperties properties{XR_TYPE_INSTANCE_PROPERTIES};
  XR(xrGetInstanceProperties(xr, &properties));
  std::printf("runtime=%s version=%u.%u.%u xr=%p\n", properties.runtimeName,
              unsigned(XR_VERSION_MAJOR(properties.runtimeVersion)),
              unsigned(XR_VERSION_MINOR(properties.runtimeVersion)),
              unsigned(XR_VERSION_PATCH(properties.runtimeVersion)), (void*)xr);
  XrSystemGetInfo system_info{XR_TYPE_SYSTEM_GET_INFO};
  system_info.formFactor = XR_FORM_FACTOR_HEAD_MOUNTED_DISPLAY;
  XR(xrGetSystem(xr, &system_info, &system_id));
  uint32_t count = 0;
  XR(xrEnumerateEnvironmentBlendModes(xr, system_id, XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO, 0, &count, nullptr));
  std::vector<XrEnvironmentBlendMode> modes(count);
  XR(xrEnumerateEnvironmentBlendModes(xr, system_id, XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO, count, &count, modes.data()));
  if (modes.empty()) throw std::runtime_error("No stereo blend mode");
  blend_mode = modes[0];
}

struct Graphics {
  VkInstance instance = VK_NULL_HANDLE;
  VkPhysicalDevice physical = VK_NULL_HANDLE;
  VkDevice device = VK_NULL_HANDLE;
  uint32_t family = 0;

  void create() {
    auto requirements = load<PFN_xrGetVulkanGraphicsRequirements2KHR>("xrGetVulkanGraphicsRequirements2KHR");
    XrGraphicsRequirementsVulkan2KHR req{XR_TYPE_GRAPHICS_REQUIREMENTS_VULKAN2_KHR};
    XR(requirements(xr, system_id, &req));
    VkResult result = VK_ERROR_UNKNOWN;
    if (!instance) {
      VkApplicationInfo app{VK_STRUCTURE_TYPE_APPLICATION_INFO};
      app.pApplicationName = "OpenXR reentry repro";
      app.apiVersion = VK_API_VERSION_1_1;
      if (req.minApiVersionSupported > XR_MAKE_VERSION(1, 1, 0) || req.maxApiVersionSupported < XR_MAKE_VERSION(1, 1, 0))
        throw std::runtime_error("Runtime does not support Vulkan 1.1");
      VkInstanceCreateInfo ci{VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO};
      ci.pApplicationInfo = &app;
      XrVulkanInstanceCreateInfoKHR xi{XR_TYPE_VULKAN_INSTANCE_CREATE_INFO_KHR};
      xi.systemId = system_id;
      xi.pfnGetInstanceProcAddr = vkGetInstanceProcAddr;
      xi.vulkanCreateInfo = &ci;
      XR(load<PFN_xrCreateVulkanInstanceKHR>("xrCreateVulkanInstanceKHR")(xr, &xi, &instance, &result));
      VK(result);
      XrVulkanGraphicsDeviceGetInfoKHR gi{XR_TYPE_VULKAN_GRAPHICS_DEVICE_GET_INFO_KHR};
      gi.systemId = system_id;
      gi.vulkanInstance = instance;
      XR(load<PFN_xrGetVulkanGraphicsDevice2KHR>("xrGetVulkanGraphicsDevice2KHR")(xr, &gi, &physical));
    }
    uint32_t count = 0;
    vkGetPhysicalDeviceQueueFamilyProperties(physical, &count, nullptr);
    std::vector<VkQueueFamilyProperties> queues(count);
    vkGetPhysicalDeviceQueueFamilyProperties(physical, &count, queues.data());
    for (family = 0; family < count; ++family)
      if (queues[family].queueFlags & VK_QUEUE_GRAPHICS_BIT) break;
    if (family == count) throw std::runtime_error("No graphics queue");
    float priority = 1;
    VkDeviceQueueCreateInfo qi{VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO};
    qi.queueFamilyIndex = family;
    qi.queueCount = 1;
    qi.pQueuePriorities = &priority;
    VkDeviceCreateInfo di{VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO};
    di.queueCreateInfoCount = 1;
    di.pQueueCreateInfos = &qi;
    XrVulkanDeviceCreateInfoKHR xd{XR_TYPE_VULKAN_DEVICE_CREATE_INFO_KHR};
    xd.systemId = system_id;
    xd.pfnGetInstanceProcAddr = vkGetInstanceProcAddr;
    xd.vulkanPhysicalDevice = physical;
    xd.vulkanCreateInfo = &di;
    XR(load<PFN_xrCreateVulkanDeviceKHR>("xrCreateVulkanDeviceKHR")(xr, &xd, &device, &result));
    VK(result);
    std::printf("vkInstance=%p vkDevice=%p queueFamily=%u\n", (void*)instance, (void*)device, family);
  }

  void destroy(bool keep_instance = false) {
    if (device) { VK(vkDeviceWaitIdle(device)); vkDestroyDevice(device, nullptr); }
    if (instance && !keep_instance) { vkDestroyInstance(instance, nullptr); instance = VK_NULL_HANDLE; }
    device = VK_NULL_HANDLE;
  }
};

static void run_session(const Graphics& graphics, int cycle) {
  XrGraphicsBindingVulkan2KHR binding{XR_TYPE_GRAPHICS_BINDING_VULKAN2_KHR};
  binding.instance = graphics.instance;
  binding.physicalDevice = graphics.physical;
  binding.device = graphics.device;
  binding.queueFamilyIndex = graphics.family;
  XrSessionCreateInfo ci{XR_TYPE_SESSION_CREATE_INFO};
  ci.next = &binding;
  ci.systemId = system_id;
  XrSession session = XR_NULL_HANDLE;
  XR(xrCreateSession(xr, &ci, &session));
  std::printf("cycle=%d session=%p created\n", cycle, (void*)session);
  bool running = false, requested_exit = false, stopped = false;
  int frames = 0;
  auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(30);
  while (!stopped) {
    if (std::chrono::steady_clock::now() > deadline) throw std::runtime_error("Session lifecycle timed out");
    for (;;) {
      XrEventDataBuffer event{XR_TYPE_EVENT_DATA_BUFFER};
      XrResult result = xrPollEvent(xr, &event);
      if (result == XR_EVENT_UNAVAILABLE) break;
      XR(result);
      if (event.type != XR_TYPE_EVENT_DATA_SESSION_STATE_CHANGED) continue;
      const auto& state = reinterpret_cast<XrEventDataSessionStateChanged&>(event);
      if (state.session != session) continue;
      std::printf("cycle=%d state=%d\n", cycle, int(state.state));
      if (state.state == XR_SESSION_STATE_READY) {
        XrSessionBeginInfo begin{XR_TYPE_SESSION_BEGIN_INFO};
        begin.primaryViewConfigurationType = XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO;
        XR(xrBeginSession(session, &begin));
        running = true;
      } else if (state.state == XR_SESSION_STATE_STOPPING) {
        XR(xrEndSession(session));
        running = false;
        stopped = true;
      } else if (state.state == XR_SESSION_STATE_LOSS_PENDING) {
        throw std::runtime_error("Session loss pending");
      }
    }
    if (running) {
      XrFrameWaitInfo wait{XR_TYPE_FRAME_WAIT_INFO};
      XrFrameState state{XR_TYPE_FRAME_STATE};
      XR(xrWaitFrame(session, &wait, &state));
      std::printf("cycle=%d frame=%d xrBeginFrame\n", cycle, frames + 1);
      XrFrameBeginInfo begin{XR_TYPE_FRAME_BEGIN_INFO};
      XR(xrBeginFrame(session, &begin));
      XrFrameEndInfo end{XR_TYPE_FRAME_END_INFO};
      end.displayTime = state.predictedDisplayTime;
      end.environmentBlendMode = blend_mode;
      // A frame with zero composition layers is valid; no renderer is needed.
      XR(xrEndFrame(session, &end));
      if (++frames >= 4 && !requested_exit) {
        XR(xrRequestExitSession(session));
        requested_exit = true;
      }
    } else if (!stopped) {
      std::this_thread::sleep_for(std::chrono::milliseconds(10));
    }
  }
  XR(xrDestroySession(session));
  std::printf("cycle=%d session destroyed frames=%d\n", cycle, frames);
}

int main(int argc, char** argv) {
  std::setvbuf(stdout, nullptr, _IONBF, 0);
  const bool reuse = argc == 2 && std::strcmp(argv[1], "--reuse-device") == 0;
  if (argc > 1 && !reuse) {
    std::fprintf(stderr, "Usage: %s [--reuse-device]\n", argv[0]);
    return 2;
  }
  try {
    std::printf("mode=%s sessions=2 framesPerSession=4\n", reuse ? "reuse-device" : "switch-device");
    create_instance();
    Graphics first;
    first.create();
    run_session(first, 1);
    Graphics second = first;
    second.device = VK_NULL_HANDLE;
    // Keep device A alive: device B cannot reuse its address, and the runtime
    // can still access A until both sessions and the XrInstance are destroyed.
    if (!reuse) second.create();
    run_session(reuse ? first : second, 2);
    XR(xrDestroyInstance(xr));
    xr = XR_NULL_HANDLE;
    if (!reuse) second.destroy(true);
    first.destroy();
    std::puts("PASS: both session cycles completed");
    return 0;
  } catch (const std::exception& error) {
    std::fprintf(stderr, "FAIL: %s\n", error.what());
    return 1;
  }
}
