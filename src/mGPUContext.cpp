#include "mGPUContext.h"
#include "mGenome.h"
#include "mLog.h"

#define MMKERNELSRC(...) #__VA_ARGS__

namespace mmga {
    const char * mGPUContext::bilinear_alg_name = "cl_bilinear_alg";
    const char * mGPUContext::bilinear_alg_src =
#include "cl_bilinear_alg_naive"    

            mGPUContext::mGPUContext(){
        mm_log;

        int num_entries = 1; // private, const
        int properties = 0;
        int num_devices = 1;
        cl_context_properties ctx_properties = 0;

        // Connect to a compute device
        err = clGetPlatformIDs(num_entries, &platform, NULL);
        if (err != CL_SUCCESS) {
            cerr << "Error: Failed to find a platform!" << endl << err << endl;
            exit(EXIT_FAILURE);
        }

        // Get a device of the appropriate type
        err = clGetDeviceIDs(platform, CL_DEVICE_TYPE_GPU, num_entries, &device, NULL);
        if (err != CL_SUCCESS) {
            cerr << "Error: Failed to create a device group!" << endl << err << endl;
            exit(EXIT_FAILURE);
        }

        // Create a compute context
        context = clCreateContext(&ctx_properties, num_devices, &device, NULL, NULL, &err);
        if (!context) {
            cerr << "Error: Failed to create a compute context!" << endl << err << endl;
            exit(EXIT_FAILURE);
        }

        // Create a command commands
        command_queue = clCreateCommandQueue(context, device, properties, &err);
        if (!command_queue) {
            cerr << "Error: Failed to create a command commands!" << endl << err << endl;
            exit(EXIT_FAILURE);
        }

        setupKernel(bilinear_alg_name, bilinear_alg_src, bilinear_kernel);
    }

    void mGPUContext::setupKernel(const char * kernel_name, const char * kernel_src, cl_kernel & kernel_obj) {
        // Create the compute program from the source buffer
        mm_log << "setting up kernel " << kernel_name;

        cl_program program = clCreateProgramWithSource(context, 1,
                (const char **) &kernel_src, NULL, &err);

        if (!program) {
            cerr << "Error: Failed to create compute program!" << endl << err << endl;
            exit(EXIT_FAILURE);
        }

        // Build the program executable
        err = clBuildProgram(program, 0, NULL, NULL, NULL, NULL);
        if (err != CL_SUCCESS) {
            size_t len;
            char buffer[4096];
            cerr << "Error: Failed to build program executable!" << endl << err << endl;
            clGetProgramBuildInfo(program, device, CL_PROGRAM_BUILD_LOG, sizeof (buffer), buffer, &len);
            cerr << buffer << endl;
            exit(EXIT_FAILURE);
        }

        // Create the compute kernel in the program
        kernel_obj = clCreateKernel(program, kernel_name, &err);
        clReleaseProgram(program);
        if (!kernel_obj || err != CL_SUCCESS) {
            cerr << "Error: Failed to create compute kernel!" << endl << err << endl;
            exit(EXIT_FAILURE);
        }
    }

    mGPUContext::~mGPUContext() {
        mm_log;
        //OpenCL specific memory cleanup
        clReleaseKernel(this->bilinear_kernel);
        clReleaseCommandQueue(this->command_queue);
        clReleaseContext(this->context);
    }

    mGPUContext * mGPUContext::getContext() {
        static mGPUContext __ctx;
        return & __ctx;
    }

    void mGPUContext::evaluate(GAPopulation & pop) {
        //(a) convert pop into float arrays using the mPArrayAdapter
        mm_log;

        cl_mem cl_A; // device memory for A coefficient
        cl_mem cl_B; // device memory for B coefficient
        cl_mem cl_C; //device memory for C coefficient
        cl_mem cl_sigma; //device memory for sigma size
        cl_mem cl_delta; //device memory for delta size
        cl_mem cl_R; // device memory for the result array
        float * A; //host memory for A array of matrix
        float * B; //host memory for B array of matrix
        float * C; //host memory for C array of matrix
        float * R; // host memory for the Result array
        int sigma; // host memory for sigma size
        int delta; // host memory for delta size        

        float * kron; //host memory for precalculated kronecker products
        cl_mem cl_kron;
        if (pop.size() == 0) return;

        //all operations must be performed using ctx
        mGPUContext * ctx = mGPUContext::getContext();
        int mat_floats = ((mGenome&) pop.individual(0)).length() / 3;
        int pop_sz = pop.size();
        int A_size = pop_sz * mat_floats;
        cout << "popsize:" << pop_sz << endl;
        A = new float[A_size];
        B = new float[A_size];
        C = new float[A_size];
        R = new float[pop_sz];
        delta = ((mGenome&) pop.individual(0)).matrixSize();
        sigma = ((mGenome&) pop.individual(0)).numberOfMultiplications();

        int delta2 = delta * delta;
        int delta6 = delta2 * delta2 * delta2;
        kron = new float[delta6];

        for (int i = 0, p = 0; i < delta; ++i)
            for (int j = 0; j < delta; ++j)
                for (int k = 0; k < delta; ++k)
                    for (int l = 0; l < delta; ++l)
                        for (int m = 0; m < delta; ++m)
                            for (int n = 0; n < delta; ++n)
                                kron[p++] = (i == n) * (j == k) * (l == m);

        mPArrayAdapter()(pop, A, B, C);

        // Batch GPU allocations to stay within CL_DEVICE_MAX_MEM_ALLOC_SIZE / VRAM limits (-4 fix)
        cl_ulong max_alloc = 0;
        clGetDeviceInfo(ctx->device, CL_DEVICE_MAX_MEM_ALLOC_SIZE, sizeof(max_alloc), &max_alloc, NULL);
        int max_batch = pop_sz;
        if (max_alloc > 0 && mat_floats > 0) {
            // Leave headroom across the 3 coefficient buffers (A, B, C)
            cl_ulong safe_bytes = max_alloc / 4;
            int cap = (int) (safe_bytes / (sizeof (float) * mat_floats));
            if (cap < 1) cap = 1;
            if (cap < max_batch) max_batch = cap;
        }
        if (max_batch > 65536) max_batch = 65536;

        int batch_floats = max_batch * mat_floats;
        ctx->local_size = 1;

        // Allocation of device memory (sized for max_batch)
        cl_int errA = CL_SUCCESS, errB = CL_SUCCESS, errC = CL_SUCCESS;
        cl_A = clCreateBuffer(ctx->context, CL_MEM_READ_ONLY, sizeof (float) * batch_floats, NULL, &errA);
        cl_B = clCreateBuffer(ctx->context, CL_MEM_READ_ONLY, sizeof (float) * batch_floats, NULL, &errB);
        cl_C = clCreateBuffer(ctx->context, CL_MEM_READ_ONLY, sizeof (float) * batch_floats, NULL, &errC);

        //Allocation of delta, sigma parameters in CL
        cl_delta = clCreateBuffer(ctx->context, CL_MEM_READ_ONLY, sizeof (int), NULL, NULL);
        cl_sigma = clCreateBuffer(ctx->context, CL_MEM_READ_ONLY, sizeof (int), NULL, NULL);

        cl_kron = clCreateBuffer(ctx->context, CL_MEM_READ_ONLY, sizeof (float) * delta6, NULL, NULL);

        //Allocation of the Result multi dimensional arrays in CL
        cl_R = clCreateBuffer(ctx->context, CL_MEM_READ_WRITE, sizeof (float) * max_batch, NULL, NULL);

        if (!cl_A || !cl_B || !cl_C || errA || errB || errC || !cl_sigma || !cl_delta || !cl_R || !cl_kron) {
            mm_err << "Error: Failed to allocate device memory!";
            exit(EXIT_FAILURE);
        }

        ctx->err = clEnqueueWriteBuffer(ctx->command_queue, cl_sigma, CL_TRUE, 0, sizeof (int), &sigma, 0, NULL, NULL);
        ctx->err |= clEnqueueWriteBuffer(ctx->command_queue, cl_delta, CL_TRUE, 0, sizeof (int), &delta, 0, NULL, NULL);
        ctx->err |= clEnqueueWriteBuffer(ctx->command_queue, cl_kron, CL_TRUE, 0, sizeof (float) * delta6, kron, 0, NULL, NULL);
        if (ctx->err != CL_SUCCESS) {
            cerr << "Error: Failed to write constant parameters!" << endl << ctx->err << endl;
            exit(EXIT_FAILURE);
        }

        cl_mem bilinear_args [] = {cl_A, cl_B, cl_C, cl_sigma, cl_delta, cl_kron, cl_R};

        for (int offset = 0; offset < pop_sz; offset += max_batch) {
            int cur_batch = pop_sz - offset;
            if (cur_batch > max_batch) cur_batch = max_batch;
            int cur_floats = cur_batch * mat_floats;
            int mat_offset = offset * mat_floats;
            ctx->global_size = cur_batch;

            ctx->err = clEnqueueWriteBuffer(ctx->command_queue, cl_A, CL_TRUE, 0, sizeof (float) * cur_floats, A + mat_offset, 0, NULL, NULL);
            ctx->err |= clEnqueueWriteBuffer(ctx->command_queue, cl_B, CL_TRUE, 0, sizeof (float) * cur_floats, B + mat_offset, 0, NULL, NULL);
            ctx->err |= clEnqueueWriteBuffer(ctx->command_queue, cl_C, CL_TRUE, 0, sizeof (float) * cur_floats, C + mat_offset, 0, NULL, NULL);
            if (ctx->err != CL_SUCCESS) {
                cerr << "Error: Failed to write to source array!" << endl << ctx->err << endl;
                exit(EXIT_FAILURE);
            }

            ctx->runKernel(ctx->bilinear_kernel, 7, bilinear_args);

            ctx->err = clEnqueueReadBuffer(ctx->command_queue, cl_R, CL_TRUE, 0, sizeof (float) * cur_batch, R + offset, 0, NULL, NULL);
            if (ctx->err != CL_SUCCESS) {
                cerr << "Error: Failed to read output array! " << endl << ctx->err << endl;
                exit(1);
            }
        }

        //(c) assign the fitness values to each element of pop
        for (int i = 0; i < pop_sz; ++i)
            pop.individual(i).score(R[i]);

        clReleaseMemObject(cl_A);
        clReleaseMemObject(cl_B);
        clReleaseMemObject(cl_C);
        clReleaseMemObject(cl_R);
        clReleaseMemObject(cl_delta);
        clReleaseMemObject(cl_sigma);
        clReleaseMemObject(cl_kron);
        delete [] A;
        delete [] B;
        delete [] C;
        delete [] R;
        delete [] kron;

    }

    void mGPUContext::runKernel(cl_kernel & kernel, int nrparam, cl_mem * mem) {
        mm_log;
        mGPUContext * ctx = this->getContext();
        ctx->err = 0;

        for (int i = 0; i < nrparam; ++i) {
            ctx->err = clSetKernelArg(kernel, i, sizeof (cl_mem), &mem[i]);
            if (ctx->err != CL_SUCCESS) {
                mm_err << "Error: Failed to set kernel argument " << i << endl << ctx->err << endl;
                exit(EXIT_FAILURE);
            }
        }

        //Execute the kernel on our data
        ctx->err = clEnqueueNDRangeKernel(ctx->command_queue, kernel, 1, NULL, &ctx->global_size, &ctx->local_size, 0, NULL, NULL);

        if (ctx->err) {
            cerr << "Error: Failed to execute kernel!" << endl;
            exit(EXIT_FAILURE);
        }

        // Wait for all commands to complete
        clFinish(ctx->command_queue);
    }
}





