# Custom AniPlay New Architecture CMake entry point (preserves React Native autolinking + links AniPlay C++ JSI engine)
cmake_minimum_required(VERSION 3.13)

# Define the library name here (must stay `appmodules` for React Native New Architecture).
project(appmodules)

# Includes React Native New Architecture (Fabric, JSI, fbjni, autolinking + all *.cpp in src/main/jni).
include(${REACT_ANDROID_DIR}/cmake-utils/ReactNative-application.cmake)
